import type { Node } from "web-tree-sitter";
import { classify, defineOf, type PhpAssignedValue } from "./assignments.ts";
import { resolvedOf, type PhpResolvedValue } from "./tracing.ts";
import { withTree, type PhpDocument } from "./ast.ts";
import { TYPE_DECLARATIONS, statements, topLevelTypes, variableName } from "./syntax.ts";

export type PhpReadValue = { text: string; constant: boolean; value?: string | number; name?: string };
/** An argument of a call: its read value plus the kind of its expression (A-235). */
export type PhpCallArgument = PhpReadValue & { kind: PhpAssignedValue["kind"]; resolved?: PhpResolvedValue };
export type PhpCallEntry = {
  callee: string;
  kind: "function" | "method" | "new" | "static" | "shell";
  name: string;
  receiver?: string;
  qualified?: string;
  line: number;
  column: number;
  args: PhpCallArgument[];
};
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
  /** The type of a backed enum, such as `string` in `enum Status: string`; absent for any other type. */
  backing?: "string" | "int";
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
export const CALLS = [
  "function_call_expression",
  "member_call_expression",
  "nullsafe_member_call_expression",
  "scoped_call_expression",
  "object_creation_expression",
  "shell_command_expression",
];

export function placeOf(node: Node): { line: number; column: number } {
  return { line: node.startPosition.row + 1, column: node.startPosition.column + 1 };
}

/**
 * The value of a double-quoted string body, as PHP decodes its escapes; an unknown escape keeps its
 * backslash. A heredoc body keeps the backslash of `\"` too, since its quotes need no escape.
 */
function decode(body: string, heredoc = false): string {
  return body.replace(/\\(u\{[0-9a-fA-F]+\}|x[0-9a-fA-F]{1,2}|[0-7]{1,3}|.)/gs, (escape: string, code: string) => {
    if (/^u\{/.test(code)) {
      const point = parseInt(code.slice(2, -1), 16);
      return point <= 0x10ffff ? String.fromCodePoint(point) : escape;
    }
    if (/^x[0-9a-fA-F]/.test(code)) return String.fromCharCode(parseInt(code.slice(1), 16));
    if (/^[0-7]/.test(code)) return String.fromCharCode(parseInt(code, 8) & 0xff);
    return heredoc && code === '"' ? escape : (ESCAPES[code] ?? escape);
  });
}

/**
 * The body of a heredoc or nowdoc without the indentation of its closing marker and without the
 * newline before the marker. `undefined` when PHP refuses the document: the marker indents with
 * tabs and spaces together, or a line is indented less than the marker or with the other character.
 */
function documentBody(node: Node): string | undefined {
  const end = node.namedChildren.find((child) => child.type === "heredoc_end")!;
  const text = node.text;
  const endAt = end.startIndex - node.startIndex;
  const first = text.indexOf("\n");
  const last = text.lastIndexOf("\n", endAt - 1);
  const indent = text.slice(last + 1, endAt);
  if (!/^( *|\t*)$/.test(indent)) return undefined;
  if (last === first) return "";
  const lines: string[] = [];
  for (const line of text.slice(first + 1, last).replace(/\r$/, "").split("\n")) {
    let removed = 0;
    while (removed < indent.length && (line[removed] === " " || line[removed] === "\t")) {
      if (line[removed] !== indent[0]) return undefined;
      removed++;
    }
    if (removed < indent.length && line.slice(removed).replace(/\r$/, "") !== "") return undefined;
    lines.push(line.slice(removed));
  }
  return lines.join("\n");
}

/** Whether a heredoc holds a variable or an expression, which a quoted string value cannot. */
export const interpolates = (heredoc: Node): boolean =>
  (heredoc.namedChildren.find((child) => child.type === "heredoc_body")?.namedChildren ?? []).some((child) => child.type !== "string_content" && child.type !== "escape_sequence");

export function literalValue(node: Node): string | number | undefined {
  switch (node.type) {
    case "string":
      return node.text.replace(/^[bB]?'|'$/g, "").replace(/\\(['\\])/g, "$1");
    case "encapsed_string":
      if (!node.namedChildren.every((child) => child.type === "string_content" || child.type === "escape_sequence")) return undefined;
      return decode(node.text.replace(/^[bB]?"|"$/g, ""));
    case "heredoc":
    case "nowdoc": {
      const body = node.type === "heredoc" && interpolates(node) ? undefined : documentBody(node);
      return body === undefined || node.type === "nowdoc" ? body : decode(body, true);
    }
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

/** The type declaration, or anonymous class, that holds `node`; `undefined` outside any type. */
function enclosingType(node: Node): Node | undefined {
  for (let at = node.parent; at !== null; at = at.parent) if (TYPE_DECLARATIONS.has(at.type) || at.type === "anonymous_class") return at;
  return undefined;
}

/**
 * The initializer of every constant of the file, keyed by scope and name: `:NAME` for a `const`
 * outside any type or a `define()` at the top level or in a namespace, `<type id>:NAME` for a
 * constant of a type. The first declaration of a name in the file wins.
 */
function constants(root: Node): Map<string, Node> {
  const declared = root.descendantsOfType("const_element").flatMap((element) => {
    const [name, ...rest] = element!.namedChildren;
    const initializer = rest.at(-1);
    return name === undefined || initializer === undefined ? [] : [{ at: element!.startIndex, key: `${enclosingType(element!)?.id ?? ""}:${name.text}`, initializer }];
  });
  for (const { node } of statements(root)) {
    const define = node.type === "expression_statement" ? defineOf(node.namedChildren[0]!) : undefined;
    if (define?.plain) declared.push({ at: node.startIndex, key: `:${define.name}`, initializer: define.value });
  }
  const found = new Map<string, Node>();
  for (const { key, initializer } of declared.sort((a, b) => a.at - b.at)) if (!found.has(key)) found.set(key, initializer);
  return found;
}

/** The names a type inherits from: the parents of its `extends`, then its interfaces. */
const heritage = (type: Node): Node[] =>
  type.namedChildren
    .filter((clause) => clause.type === "base_clause" || clause.type === "class_interface_clause")
    .flatMap((clause) => clause.namedChildren.filter((name) => name.type === "name" || name.type === "qualified_name"));

function reader(root: Node): Reader {
  const consts = constants(root);
  const types = topLevelTypes(root);
  let qualify: ReturnType<typeof qualifier> | undefined;

  /** The one type of the file that `written`, a class name written inside `at`, names; none when the file does not settle it. */
  function typeNamed(written: Node, at: Node): Node | undefined {
    qualify ??= qualifier(root);
    const full = (qualify(at, written, "class") ?? compact(written.text).replace(/^\\/, "")).toLowerCase();
    const found = types.filter(({ node, namespace }) => `${namespace === "" ? "" : `${namespace}\\`}${node.childForFieldName("name")!.text}`.toLowerCase() === full);
    return found.length === 1 ? found[0]!.node : undefined;
  }

  /** The initializer of `name` among the constants `type` inherits, depth first; `seen` keeps a cycle of heritage from looping. */
  function inherited(type: Node, name: string, seen: Set<number>): Node | undefined {
    for (const parent of heritage(type)) {
      const target = typeNamed(parent, type);
      if (target !== undefined && !seen.has(target.id)) {
        seen.add(target.id);
        const found = consts.get(`${target.id}:${name}`) ?? inherited(target, name, seen);
        if (found !== undefined) return found;
      }
    }
    return undefined;
  }

  /** The initializer of the constant a bare name, `\NAME`, `self::NAME`, `static::NAME`, `parent::NAME` or `Other::NAME` names. */
  function initializerOf(node: Node): Node | undefined {
    if (node.type === "name") return consts.get(`:${node.text}`);
    if (node.type === "qualified_name") {
      const written = compact(node.text);
      return written.startsWith("\\") ? consts.get(`:${written.slice(1)}`) : undefined;
    }
    if (node.type !== "class_constant_access_expression") return undefined;
    const scope = node.namedChildren[0]!;
    const name = node.namedChildren.at(-1)!.text;
    if (scope.type === "name" || scope.type === "qualified_name") {
      const target = typeNamed(scope, node);
      return target === undefined ? undefined : (consts.get(`${target.id}:${name}`) ?? inherited(target, name, new Set([target.id])));
    }
    const type = scope.type === "relative_scope" ? enclosingType(node) : undefined;
    if (type === undefined) return undefined;
    const own = consts.get(`${type.id}:${name}`);
    switch (scope.text.toLowerCase()) {
      case "self":
        return own ?? inherited(type, name, new Set([type.id]));
      case "static":
        return own;
      default:
        return inherited(type, name, new Set([type.id]));
    }
  }

  function resolve(node: Node, followed: Set<number> = new Set()): Node {
    const initializer = initializerOf(node);
    if (initializer === undefined || followed.has(initializer.id)) return node;
    followed.add(initializer.id);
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

/** The class a `new` creates: a name, an expression or an anonymous class; `undefined` for a `new` with none. */
function createdClass(node: Node): Node | undefined {
  return node.namedChildren.find((child) => child.type !== "arguments" && child.type !== "attribute_list");
}

/** The command of a backtick operator, read like a double-quoted string. */
function commandOf(node: Node): PhpCallArgument {
  const constant = node.namedChildren.every((child) => child.type === "string_content" || child.type === "escape_sequence");
  return constant
    ? { text: node.text, constant, value: decode(node.text.slice(1, -1)), kind: "string" }
    : { text: node.text, constant, kind: "interpolated" };
}

/** The callee as written before the argument list: the class of a `new`, `class` for an anonymous class (A-201). */
export function calleeOf(node: Node): string {
  if (node.type === "shell_command_expression") return "shell_exec";
  if (node.type === "object_creation_expression") {
    const target = createdClass(node);
    return target === undefined || target.type === "anonymous_class" ? "class" : target.text;
  }
  const list = node.childForFieldName("arguments")!;
  return node.text.slice(0, list.startIndex - node.startIndex).trimEnd();
}

export const compact = (name: string): string => name.replace(/\s+/g, "");
const NAMES = new Set(["name", "qualified_name", "relative_name"]);
const RELATIVE = new Set(["self", "static", "parent"]);
// Language constructs written like calls: PHP never resolves them through an import or a namespace.
const CONSTRUCTS = new Set(["isset", "empty", "eval", "exit", "die", "unset", "list", "array", "print"]);

type Described = Pick<PhpCallEntry, "kind" | "name" | "receiver"> & { subject?: Node };

/** What a call is (A-233), and the written name that A-234 may resolve: `subject`. */
function describe(node: Node): Described {
  const field = (name: string): Node => node.childForFieldName(name)!;
  const resolvable = (name: Node): Node | undefined =>
    (name.type === "name" || name.type === "qualified_name") && !RELATIVE.has(name.text.toLowerCase()) ? name : undefined;
  switch (node.type) {
    // PHP runs a backtick command as it runs shell_exec() (A-265).
    case "shell_command_expression":
      return { kind: "shell", name: "shell_exec" };
    case "member_call_expression":
    case "nullsafe_member_call_expression":
      return { kind: "method", name: field("name").text, receiver: field("object").text };
    case "scoped_call_expression": {
      const member = field("name");
      return { kind: "static", name: member.text, receiver: field("scope").text, ...(member.type === "name" && { subject: resolvable(field("scope")) }) };
    }
    case "object_creation_expression": {
      const target = createdClass(node);
      if (target === undefined || target.type === "anonymous_class") return { kind: "new", name: "class" };
      return { kind: "new", name: NAMES.has(target.type) ? compact(target.text).split("\\").pop()! : target.text, subject: resolvable(target) };
    }
    default: {
      const target = field("function");
      const construct = target.type === "name" && CONSTRUCTS.has(target.text.toLowerCase());
      return { kind: "function", name: NAMES.has(target.type) ? compact(target.text).split("\\").pop()! : target.text, ...(!construct && { subject: resolvable(target) }) };
    }
  }
}

/**
 * A resolver of the names a node writes (A-234, A-237): the name as the namespace and the use
 * statements before `node` resolve it, `undefined` when the file alone does not settle it.
 */
function qualifier(root: Node): (call: Node, subject: Node, role: "function" | "class") => string | undefined {
  const scopes = statements(root);
  const imports = scopes.flatMap(({ node, namespace }) =>
    node.type === "namespace_use_declaration" ? usesOf(node).map((use) => ({ ...use, namespace, at: node.startIndex, key: (use.alias ?? use.name.split("\\").pop()!).toLowerCase() })) : []
  );
  return (call, subject, role) => {
    const written = compact(subject.text);
    if (written.startsWith("\\")) return written.slice(1);
    let current = 0;
    while (current + 1 < scopes.length && scopes[current + 1]!.node.startIndex <= call.startIndex) current++;
    const { namespace } = scopes[current]!;
    const [first, ...rest] = written.split("\\");
    const wanted = rest.length > 0 ? "class" : role;
    const imported = imports.find((use) => use.namespace === namespace && use.at <= call.startIndex && use.kind === wanted && use.key === first!.toLowerCase());
    if (imported !== undefined) return [imported.name, ...rest].join("\\");
    if (namespace === "" || (role === "function" && rest.length === 0)) return undefined;
    return `${namespace}\\${written}`;
  };
}

/** The read value of each argument, plus `name` for a named one; a spread argument is not constant. */
export function argumentsOf(node: Node, read: Reader): PhpCallArgument[] {
  if (node.type === "shell_command_expression") return [commandOf(node)];
  return (argumentList(node)?.namedChildren ?? [])
    .filter((argument) => argument.type === "argument")
    .map((argument) => {
      const name = argument.childForFieldName("name");
      const value = argument.namedChildren.filter((child) => child.id !== name?.id && child.type !== "comment").at(-1)!;
      const kind = value.type === "variadic_unpacking" ? "other" : classify(value).kind;
      const resolved = value.type === "variable_name" ? resolvedOf(value, node, read) : undefined;
      return { ...(name !== null && { name: name.text }), ...read(value), kind, ...(resolved !== undefined && { resolved }) };
    });
}

/** Every function call, method call, static call and `new` whose callee is written as `callee`, or every one when omitted (A-201, A-233, A-234). */
export function calls(ast: PhpDocument, callee?: string): PhpCallEntry[] {
  return withValues(ast, (root, read) => {
    const qualify = qualifier(root);
    return root.descendantsOfType(CALLS).flatMap((node) => {
      const found = calleeOf(node!);
      if (callee !== undefined && found !== callee) return [];
      const { kind, name, receiver, subject } = describe(node!);
      const resolved = subject === undefined ? undefined : qualify(node!, subject, kind === "function" ? "function" : "class");
      const qualified = resolved !== undefined && kind === "static" ? `${resolved}::${name}` : resolved;
      return [
        {
          callee: found,
          kind,
          name,
          ...(receiver !== undefined && { receiver }),
          ...(qualified !== undefined && { qualified }),
          ...placeOf(node!),
          args: argumentsOf(node!, read),
        },
      ];
    });
  });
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

/** Every class, interface, trait and enum at the top level or in a namespace, with its namespace, attributes, parents, traits and members, and the backing type of an enum (A-203, A-239). */
export function getTypes(ast: PhpDocument): PhpTypeEntry[] {
  return withTree(ast.text, (root) =>
    topLevelTypes(root).map(({ node, namespace }) => {
      const name = node.childForFieldName("name")!;
      const body = node.childForFieldName("body")?.namedChildren ?? [];
      const backing = node.type === "enum_declaration" ? node.namedChildren.find((child) => child.type === "primitive_type")?.text as PhpTypeEntry["backing"] : undefined;
      return {
        name: name.text,
        namespace,
        kind: KINDS[node.type]!,
        ...(backing !== undefined && { backing }),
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
