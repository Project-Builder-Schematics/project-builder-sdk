import type { Node } from "web-tree-sitter";
import { withTree, type PythonDocument } from "./ast.ts";

export type ReadValue = { text: string; constant: boolean; value?: string | number; name?: string };
export type CallEntry = { callee: string; line: number; column: number; args: ReadValue[] };
export type ImportBinding = { name: string; local: string };
export type ImportEntry = {
  kind: "import" | "from";
  module: string;
  level: number;
  wildcard: boolean;
  line: number;
  column: number;
  bindings: ImportBinding[];
};
export type MethodEntry = { name: string; async: boolean; decorators: string[]; line: number; column: number };
export type FunctionEntry = MethodEntry & { kind: "function" };
export type ClassEntry = { name: string; kind: "class"; decorators: string[]; bases: string[]; methods: MethodEntry[]; line: number; column: number };
export type DefinitionEntry = FunctionEntry | ClassEntry;

type Reader = (node: Node) => ReadValue;

export function placeOf(node: Node): { line: number; column: number } {
  return { line: node.startPosition.row + 1, column: node.startPosition.column + 1 };
}

const ESCAPES: Record<string, string> = { "\\": "\\", "'": "'", '"': '"', a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\n": "" };

// Python keeps the backslash of an escape it does not know, so "\d" is two characters.
function decode(body: string, bytes: boolean): string {
  return body.replace(/\\(x[0-9a-fA-F]{2}|u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|[0-7]{1,3}|\r\n|[\s\S])/g, (all, escape: string) => {
    if (escape === "\r\n") return "";
    if (/^[0-7]/.test(escape)) return String.fromCodePoint(parseInt(escape, 8));
    if (escape[0] === "x") return String.fromCodePoint(parseInt(escape.slice(1), 16));
    if ((escape[0] === "u" || escape[0] === "U") && escape.length > 1) return bytes ? all : String.fromCodePoint(parseInt(escape.slice(1), 16));
    return ESCAPES[escape] ?? all;
  });
}

const prefixOf = (string: Node): string => /^[A-Za-z]*/.exec(string.child(0)!.text)![0].toLowerCase();

function stringValue(node: Node): string | undefined {
  if (node.namedChildren.some((child) => child.type === "interpolation")) return undefined;
  const prefix = prefixOf(node);
  // A t-string builds a Template, not a str.
  if (prefix.includes("t")) return undefined;
  const body = node.namedChildren
    .filter((child) => child.type === "string_content")
    .map((child) => child.text)
    .join("");
  const text = prefix.includes("r") ? body : decode(body, prefix.includes("b"));
  return prefix.includes("f") ? text.replaceAll("{{", "{").replaceAll("}}", "}") : text;
}

function literalValue(node: Node): string | number | undefined {
  switch (node.type) {
    case "string":
      return stringValue(node);
    case "concatenated_string": {
      const parts = node.namedChildren.filter((child) => child.type === "string").map(stringValue);
      return parts.every((part) => part !== undefined) ? parts.join("") : undefined;
    }
    case "integer":
    case "float": {
      const text = node.text.replaceAll("_", "");
      if (/[jJ]$/.test(text)) return undefined;
      if (/^0[xob]/i.test(text)) return parseInt(text.slice(2), { x: 16, o: 8, b: 2 }[text[1]!.toLowerCase() as "x" | "o" | "b"]);
      return Number(text);
    }
    default:
      return undefined;
  }
}

const PATTERNS: ReadonlySet<string> = new Set(["pattern_list", "tuple_pattern", "list_pattern", "list_splat_pattern", "parenthesized_expression", "tuple", "list"]);
const PARAMETER_LISTS: ReadonlySet<string> = new Set(["parameters", "lambda_parameters"]);

/** Whether `node` is the field `field` of `parent`. */
const isField = (parent: Node, field: string, node: Node): boolean => parent.childrenForFieldName(field).some((child) => child?.id === node.id);

/** The node an identifier binds through: itself, or the outermost destructuring pattern around it. */
function bindingSite(identifier: Node): { site: Node; parent: Node | null } {
  let site = identifier;
  while (site.parent !== null && PATTERNS.has(site.parent.type)) site = site.parent;
  return { site, parent: site.parent };
}

/** Whether `identifier` binds its name: a target, a parameter, a definition, an import or a capture. */
function binds(identifier: Node): boolean {
  const { site, parent } = bindingSite(identifier);
  if (parent === null) return false;
  switch (parent.type) {
    case "assignment":
    case "augmented_assignment":
    case "for_statement":
    case "for_in_clause":
      return isField(parent, "left", site);
    case "named_expression":
      return isField(parent, "name", site);
    case "as_pattern_target":
      return true;
    case "function_definition":
    case "class_definition":
    case "default_parameter":
    case "typed_default_parameter":
      return isField(parent, "name", site);
    case "typed_parameter":
      return parent.namedChild(0)?.id === site.id;
    case "list_splat_pattern":
    case "dictionary_splat_pattern":
      return parent.parent !== null && PARAMETER_LISTS.has(parent.parent.type);
    case "aliased_import":
      return isField(parent, "alias", site);
    case "dotted_name": {
      const owner = parent.parent;
      if (owner === null || parent.namedChild(0)?.id !== site.id) return false;
      if (owner.type === "case_pattern") return parent.namedChildCount === 1;
      return (owner.type === "import_statement" || owner.type === "import_from_statement") && isField(owner, "name", parent);
    }
    default:
      return PARAMETER_LISTS.has(parent.type);
  }
}

/** For each name of the file, the node every binding of it is, and the value of a plain assignment. */
function assignments(root: Node): Map<string, Node | null> {
  const found = new Map<string, Node | null>();
  for (const identifier of root.descendantsOfType("identifier")) {
    if (!binds(identifier!)) continue;
    const name = identifier!.text;
    const parent = identifier!.parent!;
    const single = parent.type === "assignment" && isField(parent, "left", identifier!) ? parent.childForFieldName("right") : null;
    found.set(name, found.has(name) ? null : single);
  }
  return found;
}

function reader(root: Node): Reader {
  const values = assignments(root);

  function resolve(node: Node, followed: Set<string> = new Set()): Node {
    if (node.type === "parenthesized_expression" && node.namedChildCount === 1) return resolve(node.namedChild(0)!, followed);
    if (node.type !== "identifier" || followed.has(node.text)) return node;
    const value = values.get(node.text);
    if (value === undefined || value === null) return node;
    followed.add(node.text);
    return resolve(value, followed);
  }

  // `seen` holds the resolved nodes being expanded, so a value that leads back to itself is not constant.
  function isConstant(node: Node, seen: Set<number>): boolean {
    const value = resolve(node);
    if (seen.has(value.id)) return false;
    seen.add(value.id);
    try {
      switch (value.type) {
        case "integer":
        case "float":
        case "true":
        case "false":
        case "none":
          return true;
        case "string":
          return value.namedChildren
            .filter((child) => child.type === "interpolation")
            .every((child) => {
              const expression = child.childForFieldName("expression");
              return expression !== null && isConstant(expression, seen);
            });
        case "concatenated_string":
          return value.namedChildren.filter((child) => child.type === "string").every((part) => isConstant(part, seen));
        case "binary_operator":
          return value.childForFieldName("operator")?.text === "+" && isConstant(value.childForFieldName("left")!, seen) && isConstant(value.childForFieldName("right")!, seen);
        default:
          return false;
      }
    } finally {
      seen.delete(value.id);
    }
  }

  return (node) => {
    const value = literalValue(resolve(node));
    return { text: node.text, constant: isConstant(node, new Set()), ...(value !== undefined && { value }) };
  };
}

/** Runs `fn` over a fresh tree of the document with a reader of Python values (A-182). */
function withValues<T>(doc: PythonDocument, fn: (root: Node, read: Reader) => T): T {
  return withTree(doc.text, (root) => fn(root, reader(root)));
}

const UNPACKED: ReadonlySet<string> = new Set(["list_splat", "dictionary_splat"]);

/** The read value of each argument of a call, plus `name` for a keyword argument (A-183). */
function argumentsOf(call: Node, read: Reader): ReadValue[] {
  const list = call.childForFieldName("arguments");
  if (list === null) return [];
  // `f(x for x in xs)` passes the generator itself, with no argument list around it.
  if (list.type === "generator_expression") return [read(list)];
  return list.namedChildren
    .filter((argument) => argument.type !== "comment")
    .map((argument) => {
      if (UNPACKED.has(argument.type)) return { text: argument.text, constant: false };
      if (argument.type !== "keyword_argument") return read(argument);
      return { name: argument.childForFieldName("name")!.text, ...read(argument.childForFieldName("value")!) };
    });
}

/** Every call whose callee is written as `callee`, or every one when omitted (A-183). */
export function calls(ast: PythonDocument, callee?: string): CallEntry[] {
  return withValues(ast, (root, read) =>
    root.descendantsOfType("call").flatMap((node) => {
      const found = node!.childForFieldName("function")!.text;
      if (callee !== undefined && found !== callee) return [];
      return [{ callee: found, ...placeOf(node!), args: argumentsOf(node!, read) }];
    })
  );
}

const compact = (text: string): string => text.replace(/\s+/g, "");

/** The name and the local of one imported name, `x` or `x as y`. */
function bindingOf(node: Node, local: (name: string) => string): ImportBinding {
  if (node.type !== "aliased_import") {
    const name = compact(node.text);
    return { name, local: local(name) };
  }
  return { name: compact(node.childForFieldName("name")!.text), local: node.childForFieldName("alias")!.text };
}

/** Every module an import statement of the file loads, nested ones included (A-184). */
export function getImports(ast: PythonDocument): ImportEntry[] {
  return withTree(ast.text, (root) =>
    root.descendantsOfType(["import_statement", "import_from_statement", "future_import_statement"]).flatMap((node): ImportEntry[] => {
      const place = placeOf(node!);
      const names = node!.childrenForFieldName("name").filter((child): child is Node => child !== null);
      if (node!.type === "import_statement") {
        return names.map((name) => {
          const binding = bindingOf(name, (module) => module.split(".")[0]!);
          return { kind: "import", module: binding.name, level: 0, wildcard: false, ...place, bindings: [binding] };
        });
      }
      const from = node!.childForFieldName("module_name");
      const prefix = from?.type === "relative_import" ? from.namedChildren.find((child) => child.type === "import_prefix") : undefined;
      const module = from === null ? "__future__" : compact(from.type === "relative_import" ? (from.namedChildren.find((child) => child.type === "dotted_name")?.text ?? "") : from.text);
      return [
        {
          kind: "from",
          module,
          level: prefix?.text.replace(/\s+/g, "").length ?? 0,
          wildcard: node!.namedChildren.some((child) => child.type === "wildcard_import"),
          ...place,
          bindings: names.map((name) => bindingOf(name, (imported) => imported)),
        },
      ];
    })
  );
}

const decoratorsOf = (decorated: Node | null): string[] =>
  decorated?.type === "decorated_definition"
    ? decorated.namedChildren.filter((child) => child.type === "decorator").map((decorator) => decorator.text.slice(1).trim())
    : [];

/** The definitions written directly in `container`, each with the `decorated_definition` around it, if any. */
export function definitionsIn(container: Node, types: ReadonlySet<string>): { node: Node; decorated: Node | null }[] {
  return container.namedChildren.flatMap((child): { node: Node; decorated: Node | null }[] => {
    if (types.has(child.type)) return [{ node: child, decorated: null }];
    const definition = child.type === "decorated_definition" ? child.childForFieldName("definition") : null;
    return definition !== null && types.has(definition.type) ? [{ node: definition, decorated: child }] : [];
  });
}

const FUNCTIONS: ReadonlySet<string> = new Set(["function_definition"]);
const DEFINITIONS: ReadonlySet<string> = new Set(["function_definition", "class_definition"]);

function method(node: Node, decorated: Node | null): MethodEntry {
  const name = node.childForFieldName("name")!;
  return { name: name.text, async: node.children.some((child) => child.type === "async"), decorators: decoratorsOf(decorated), ...placeOf(name) };
}

/** Every class and function of the top level, with decorators, and each class with its bases and methods (A-185). */
export function getDefinitions(ast: PythonDocument): DefinitionEntry[] {
  return withTree(ast.text, (root) =>
    definitionsIn(root, DEFINITIONS).map(({ node, decorated }): DefinitionEntry => {
      if (node.type === "function_definition") {
        const { name, async, decorators, line, column } = method(node, decorated);
        return { name, kind: "function", async, decorators, line, column };
      }
      const name = node.childForFieldName("name")!;
      const body = node.childForFieldName("body");
      return {
        name: name.text,
        kind: "class",
        decorators: decoratorsOf(decorated),
        bases: (node.childForFieldName("superclasses")?.namedChildren ?? []).filter((base) => base.type !== "comment").map((base) => base.text),
        methods: body === null ? [] : definitionsIn(body, FUNCTIONS).map((found) => method(found.node, found.decorated)),
        ...placeOf(name),
      };
    })
  );
}
