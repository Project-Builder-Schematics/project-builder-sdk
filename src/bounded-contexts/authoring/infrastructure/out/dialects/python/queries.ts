import type { Node } from "web-tree-sitter";
import { withTree, type PythonDocument } from "./ast.ts";
import { isIdentifier } from "./names.ts";

export type ReadValue = { text: string; constant: boolean; value?: string | number; name?: string };
type Resolved = ReadValue & { kind: AssignmentValueKind; line: number; column: number };
export type CallArgument = ReadValue & { kind: AssignmentValueKind; resolved?: Resolved; reaching?: Resolved[] };
export type CallEntry = {
  callee: string;
  line: number;
  column: number;
  args: CallArgument[];
  kind?: "function" | "method";
  name?: string;
  receiver?: string;
  qualified?: string;
};
export type AssignmentValueKind = "string" | "interpolated" | "concatenation" | "number" | "boolean" | "null" | "call" | "identifier" | "other";
export type AssignmentEntry = {
  kind: "variable" | "attribute" | "key";
  target: string;
  name: string;
  value: { kind: AssignmentValueKind; text: string; string?: string };
  line: number;
  column: number;
};
export type DictEntry = {
  key: ReadValue;
  value: ReadValue & { kind: AssignmentValueKind };
  line: number;
  column: number;
  container: { line: number; column: number };
  target?: string;
};
export type ImportBinding = { name: string; local: string };
export type ImportEntry = {
  kind: "import" | "from";
  module: string;
  level: number;
  wildcard: boolean;
  line: number;
  column: number;
  bindings: ImportBinding[];
  absoluteModule?: string;
};
export type ParameterKind = "positional-only" | "positional-or-keyword" | "var-positional" | "keyword-only" | "var-keyword";
export type DefinitionParameter = { name: string; annotation?: string; default?: string; kind: ParameterKind };
export type AttributeEntry = { name: string; annotation?: string; value?: AssignmentEntry["value"]; line: number; column: number };
export type MethodEntry = {
  name: string;
  async: boolean;
  decorators: string[];
  line: number;
  column: number;
  parameters: DefinitionParameter[];
  nested: DefinitionEntry[];
};
export type FunctionEntry = MethodEntry & { kind: "function" };
export type ClassEntry = {
  name: string;
  kind: "class";
  decorators: string[];
  bases: string[];
  attributes: AttributeEntry[];
  methods: MethodEntry[];
  nested: ClassEntry[];
  line: number;
  column: number;
};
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

/** Every identifier of the file that binds its name. */
const bindingIdentifiers = (root: Node): Node[] => root.descendantsOfType("identifier").filter((identifier): identifier is Node => identifier !== null && binds(identifier));

/** For each name of the file, the node every binding of it is, and the value of a plain assignment. */
function assignments(root: Node): Map<string, Node | null> {
  const found = new Map<string, Node | null>();
  for (const identifier of bindingIdentifiers(root)) {
    const name = identifier.text;
    const parent = identifier.parent!;
    const single = parent.type === "assignment" && isField(parent, "left", identifier) ? parent.childForFieldName("right") : null;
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

type Write = { node: Node; owner: Node | null };
type Scope = { walk: Node; statements: Node[] };

const NESTED_SCOPES: ReadonlySet<string> = new Set(["function_definition", "class_definition", "lambda"]);
const COMPREHENSIONS: ReadonlySet<string> = new Set(["list_comprehension", "set_comprehension", "dictionary_comprehension", "generator_expression"]);
const LOOPS: ReadonlySet<string> = new Set(["for_statement", "while_statement"]);
const DELETABLE: ReadonlySet<string> = new Set([...PATTERNS, "expression_list"]);

const contains = (outer: Node, inner: Node): boolean => outer.startIndex <= inner.startIndex && inner.endIndex <= outer.endIndex;

/** Whether `call` is in the right side of the assignment `owner`, so the write runs after it. An annotation such as `q: str` has no right side. */
const holdsCall = (owner: Node | null, call: Node): boolean => {
  const right = owner?.childForFieldName("right");
  return right !== null && right !== undefined && contains(right, call);
};

/** The scope that holds `call`: the body statements of its innermost `def` or class, or of the module. `undefined` where nothing can settle a name: a `lambda` or a comprehension. */
function scopeOf(call: Node, root: Node): Scope | undefined {
  for (let node = call; node.parent !== null; node = node.parent) {
    const parent = node.parent;
    if (COMPREHENSIONS.has(parent.type)) return undefined;
    const owned = parent.childForFieldName("body")?.id === node.id;
    if (parent.type === "lambda" && owned) return undefined;
    if ((parent.type === "function_definition" || parent.type === "class_definition") && owned) return { walk: node, statements: node.namedChildren };
  }
  return { walk: root, statements: root.namedChildren };
}

/** Calls `visit` on every node of a scope, a nested `def`, class or `lambda` itself included and its contents left out. */
function visitScope(node: Node, visit: (node: Node) => void): void {
  visit(node);
  if (!NESTED_SCOPES.has(node.type)) for (const child of node.namedChildren) visitScope(child, visit);
}

/** Whether `identifier` writes its name in the scope that holds it. A comprehension target belongs to the comprehension. */
function writes(identifier: Node): boolean {
  const { site, parent } = bindingSite(identifier);
  if (parent === null || parent.type === "for_in_clause") return false;
  if (binds(identifier)) return true;
  let top = identifier;
  while (top.parent !== null && DELETABLE.has(top.parent.type)) top = top.parent;
  if (top.parent?.type === "delete_statement") return true;
  return site.parent?.type === "type" && site.parent.parent?.type === "type_alias_statement" && isField(site.parent.parent, "left", site.parent);
}

/** Resolves the arguments of calls to the value their variable holds (A-229), reading the writes of each scope once for each name. */
function resolver(root: Node, read: Reader) {
  const found = new Map<string, { writes: Write[]; declared: boolean }>();

  function writesOf(scope: Scope, name: string) {
    const key = `${scope.walk.id}:${name}`;
    let known = found.get(key);
    if (known === undefined) {
      const list: Write[] = [];
      const declared = scope.walk.descendantsOfType(["global_statement", "nonlocal_statement"]).some((node) => node!.namedChildren.some((child) => child.text === name));
      visitScope(scope.walk, (node) => {
        const identifier = node.type === "identifier" ? node : node.type === "function_definition" || node.type === "class_definition" ? node.childForFieldName("name") : null;
        if (identifier?.text !== name || !(identifier.id !== node.id || writes(identifier))) return;
        const { site, parent } = bindingSite(identifier);
        const owner = parent !== null && (parent.type === "assignment" || parent.type === "augmented_assignment") && isField(parent, "left", site) ? parent : null;
        list.push({ node: identifier, owner });
      });
      known = { writes: list, declared };
      found.set(key, known);
    }
    return known;
  }

  const valueAt = (pair: Pair): Resolved => ({ ...read(pair.value), kind: valueOf(pair.value).kind, ...placeOf(pair.node) });

  // Whether a loop that holds the call, inside its scope, writes the name.
  const loopWrites = (call: Node, scope: Scope, known: Write[]): boolean => {
    for (let node = call.parent; node !== null && node.id !== scope.walk.id && !NESTED_SCOPES.has(node.type); node = node.parent) {
      if (LOOPS.has(node.type) && known.some(({ node: write }) => contains(node!, write))) return true;
    }
    return false;
  };

  // The value a plain `=` pairs with the name it writes, or `undefined` for any other write (A-266).
  const pairOf = ({ node, owner }: Write): Pair | undefined => {
    if (owner?.type !== "assignment") return undefined;
    let outer = owner;
    while (outer.parent?.type === "assignment") outer = outer.parent;
    const { targets, right } = assignmentTargets(outer);
    if (right === null) return undefined;
    return targets.flatMap((target) => targetPairs(target, right)).find((candidate) => candidate.node.id === node.id && candidate.kind === "variable");
  };

  const isParameter = (scope: Scope, name: string): boolean => {
    const owner = scope.walk.parent;
    const parameters = owner?.type === "function_definition" ? owner.childForFieldName("parameters") : null;
    return parameters !== null && parameters !== undefined && parameters.descendantsOfType("identifier").some((identifier) => identifier!.text === name && binds(identifier!));
  };

  // Every value the plain `=` writes of the scope can give the name at the call, when no other write can (A-266).
  function reaching(call: Node, scope: Scope, name: string, known: Write[]): Resolved[] | undefined {
    if (isParameter(scope, name) || loopWrites(call, scope, known)) return undefined;
    const pairs: { write: Write; pair: Pair }[] = [];
    for (const write of known) {
      const pair = pairOf(write);
      if (pair === undefined) return undefined;
      pairs.push({ write, pair });
    }
    const before = pairs.filter(({ write }) => write.node.startIndex < call.startIndex && !holdsCall(write.owner, call));
    const bound = before.some(({ write }) => scope.statements.some((statement) => statement.type === "expression_statement" && contains(statement, write.node)));
    return bound ? before.map(({ pair }) => valueAt(pair)) : undefined;
  }

  return (call: Node, argument: Node): { resolved?: Resolved; reaching?: Resolved[] } => {
    if (argument.type !== "identifier") return {};
    const scope = scopeOf(call, root);
    if (scope === undefined) return {};
    const name = argument.text;
    const { writes: known, declared } = writesOf(scope, name);
    if (declared) return {};
    const resolved = settle(call, scope, name, known);
    if (resolved !== undefined) return { resolved };
    const list = reaching(call, scope, name, known);
    return list === undefined ? {} : { reaching: list };
  };

  function settle(call: Node, scope: Scope, name: string, known: Write[]): Resolved | undefined {
    const settling = scope.statements.findLast((statement) => {
      const assignment = statement.type === "expression_statement" ? statement.namedChild(0) : null;
      return statement.endIndex <= call.startIndex && assignment?.type === "assignment" && assignmentTargets(assignment).targets.some((target) => target.descendantsOfType("identifier").some((identifier) => identifier!.text === name && binds(identifier!)));
    });
    if (settling === undefined) return undefined;
    const { targets, right } = assignmentTargets(settling.namedChild(0)!);
    // An annotation without a value, `q: str`, writes no value.
    if (right === null) return undefined;
    const pair = targets.flatMap((target) => targetPairs(target, right)).findLast((candidate) => candidate.kind === "variable" && candidate.name === name);
    if (pair === undefined) return undefined;
    // The write of `q = f(q)` happens after the call it holds.
    const between = known.some(({ node, owner }) => node.startIndex >= settling.endIndex && node.startIndex < call.endIndex && !holdsCall(owner, call));
    if (between || loopWrites(call, scope, known)) return undefined;
    return valueAt(pair);
  }
}

const UNPACKED: ReadonlySet<string> = new Set(["list_splat", "dictionary_splat"]);

/** The read value, the kind (A-220) and the value its variable holds (A-229) of each argument of a call, plus `name` for a keyword argument (A-183). */
function argumentsOf(call: Node, read: Reader, resolve: ReturnType<typeof resolver>): CallArgument[] {
  const list = call.childForFieldName("arguments");
  if (list === null) return [];
  const kinded = (node: Node): CallArgument => {
    return { ...read(node), kind: valueOf(node).kind, ...resolve(call, node) };
  };
  // `f(x for x in xs)` passes the generator itself, with no argument list around it.
  if (list.type === "generator_expression") return [kinded(list)];
  return list.namedChildren
    .filter((argument) => argument.type !== "comment")
    .map((argument) => {
      if (UNPACKED.has(argument.type)) return { text: argument.text, constant: false, kind: "other" };
      if (argument.type !== "keyword_argument") return kinded(argument);
      return { name: argument.childForFieldName("name")!.text, ...kinded(argument.childForFieldName("value")!) };
    });
}

const IMPORT_STATEMENTS: ReadonlySet<string> = new Set(["import_statement", "import_from_statement", "future_import_statement"]);

/**
 * What the import that binds `identifier` loads, as the prefix of a qualified name: `a.b` for
 * `import a.b as x`, `a` for `import a.b`, `a.b` for `from a import b`. `null` for a binding
 * that is not an import or whose module the file alone cannot name.
 */
function importPrefix(identifier: Node): string | null {
  let statement = identifier.parent!;
  while (statement.type === "dotted_name" || statement.type === "aliased_import") statement = statement.parent!;
  if (!IMPORT_STATEMENTS.has(statement.type)) return null;
  const alias = identifier.parent!.type === "aliased_import" && isField(identifier.parent!, "alias", identifier);
  const imported = alias ? compact(identifier.parent!.childForFieldName("name")!.text) : identifier.text;
  if (statement.type === "import_statement") return alias ? imported : identifier.text;
  const from = statement.childForFieldName("module_name");
  if (from === null) return `__future__.${imported}`;
  return from.type === "relative_import" ? null : `${compact(from.text)}.${imported}`;
}

/** For each name of the file that one import alone binds, what that import loads (A-219). */
function importedNames(root: Node): Map<string, string | null> {
  const found = new Map<string, string | null>();
  for (const identifier of bindingIdentifiers(root)) {
    const prefix = importPrefix(identifier);
    found.set(identifier.text, found.has(identifier.text) && found.get(identifier.text) !== prefix ? null : prefix);
  }
  return found;
}

/** The names of a callee written as a chain of names joined by dots, or `undefined` for any other callee. */
function chainOf(callee: Node): string[] | undefined {
  if (callee.type === "identifier") return [callee.text];
  if (callee.type !== "attribute") return undefined;
  const head = chainOf(callee.childForFieldName("object")!);
  return head && [...head, callee.childForFieldName("attribute")!.text];
}

/** The fields of a call entry that A-218 and A-219 define, each left out when it does not apply. */
function describeCall(callee: Node, imported: Map<string, string | null>): Pick<CallEntry, "kind" | "name" | "receiver" | "qualified"> {
  const chain = chainOf(callee);
  const prefix = chain && imported.get(chain[0]!);
  return {
    ...(callee.type === "identifier" && { kind: "function" as const, name: callee.text }),
    ...(callee.type === "attribute" && {
      kind: "method" as const,
      name: callee.childForFieldName("attribute")!.text,
      receiver: callee.childForFieldName("object")!.text,
    }),
    ...(chain && prefix && { qualified: [prefix, ...chain.slice(1)].join(".") }),
  };
}

/** Every call whose callee is written as `callee`, or every one when omitted (A-183, A-218, A-219). */
export function calls(ast: PythonDocument, callee?: string): CallEntry[] {
  return withValues(ast, (root, read) => {
    const imported = importedNames(root);
    const resolve = resolver(root, read);
    return root.descendantsOfType("call").flatMap((node) => {
      const function_ = node!.childForFieldName("function")!;
      if (callee !== undefined && function_.text !== callee) return [];
      return [{ callee: function_.text, ...placeOf(node!), args: argumentsOf(node!, read, resolve), ...describeCall(function_, imported) }];
    });
  });
}

const unparenthesized = (node: Node): Node => (node.type === "parenthesized_expression" && node.namedChildCount === 1 ? unparenthesized(node.namedChild(0)!) : node);

const isInterpolated = (node: Node): boolean => node.descendantsOfType("interpolation").length > 0;

/** A literal of plain `str` (not bytes, not a template) or its parts. */
const isText = (node: Node): boolean => (node.type === "string" ? !/[bt]/.test(prefixOf(node)) : node.type === "concatenated_string" && node.namedChildren.filter((part) => part.type === "string").every(isText));

/** The decoded value of a string literal, of adjacent ones, or of a `+` whose operands are all such; `undefined` for anything else. */
function joinedString(node: Node): string | undefined {
  const value = unparenthesized(node);
  if (value.type === "binary_operator" && value.childForFieldName("operator")?.text === "+") {
    const left = joinedString(value.childForFieldName("left")!);
    const right = joinedString(value.childForFieldName("right")!);
    return left === undefined || right === undefined ? undefined : left + right;
  }
  return isText(value) && !isInterpolated(value) ? literalValue(value) as string : undefined;
}

/** Classifies the right side of an assignment from its syntax alone, with no name resolved (A-216). */
function valueOf(right: Node): AssignmentEntry["value"] {
  const node = unparenthesized(right);
  const text = node.text;
  const string = joinedString(node);
  if (string !== undefined) return { kind: "string", text, string };
  const operator = node.type === "binary_operator" ? node.childForFieldName("operator")?.text : undefined;
  const left = node.type === "binary_operator" ? unparenthesized(node.childForFieldName("left")!) : undefined;
  const kind = ((): AssignmentValueKind => {
    switch (node.type) {
      case "string":
      case "concatenated_string":
        return isText(node) && isInterpolated(node) ? "interpolated" : "other";
      case "binary_operator":
        if (operator === "%" && left !== undefined && isText(left)) return "interpolated";
        return operator === "+" ? "concatenation" : "other";
      case "integer":
      case "float":
        return "number";
      case "unary_operator": {
        const operand = node.childForFieldName("argument")!;
        return /^[-+]$/.test(node.childForFieldName("operator")!.text) && (operand.type === "integer" || operand.type === "float") ? "number" : "other";
      }
      case "true":
      case "false":
        return "boolean";
      case "none":
        return "null";
      case "call":
        return "call";
      case "identifier":
        return "identifier";
      default:
        return "other";
    }
  })();
  return { kind, text };
}

const SEQUENCES: ReadonlySet<string> = new Set(["expression_list", "tuple", "list"]);
const NAME_LISTS: ReadonlySet<string> = new Set(["pattern_list", "tuple_pattern", "list_pattern"]);

type Pair = { node: Node; kind: AssignmentEntry["kind"]; name: string; value: Node };

/** The name each target of an assignment whose right side is `right` gives a value to, with the node that value is: one for most targets, one for each name of a destructuring. */
function targetPairs(target: Node, right: Node): Pair[] {
  const pair = (node: Node, kind: Pair["kind"], name: string, value: Node): Pair[] => [{ node, kind, name, value }];
  switch (target.type) {
    case "identifier":
      return target.text === "_" ? [] : pair(target, "variable", target.text, right);
    case "attribute":
      return pair(target, "attribute", target.childForFieldName("attribute")!.text, right);
    case "subscript": {
      const keys = target.childrenForFieldName("subscript");
      const key = keys.length === 1 ? keys[0]! : undefined;
      const name = key?.type === "string" && !/[bft]/.test(prefixOf(key)) ? stringValue(key) : undefined;
      return name === undefined ? [] : pair(target, "key", name, right);
    }
    default: {
      if (!NAME_LISTS.has(target.type)) return [];
      const elements = target.namedChildren;
      const values = SEQUENCES.has(right.type) ? right.namedChildren : [];
      const paired = values.length === elements.length && elements.every((element) => element.type === "identifier") && values.every((value) => value.type !== "list_splat");
      return elements.flatMap((element, index) => (element.type === "identifier" && element.text !== "_" ? pair(element, "variable", element.text, paired ? values[index]! : right) : []));
    }
  }
}

/** The targets of an assignment, `a = b = 1` included, and the one right side they all take. */
function assignmentTargets(assignment: Node): { targets: Node[]; right: Node | null } {
  const targets: Node[] = [];
  let current: Node | null = assignment;
  while (current?.type === "assignment") {
    targets.push(current.childForFieldName("left")!);
    current = current.childForFieldName("right");
  }
  return { targets, right: current };
}

/** Every assignment of a variable, an attribute or a string key, with the kind of the value it assigns (A-216). */
export function getAssignments(ast: PythonDocument): AssignmentEntry[] {
  return withTree(ast.text, (root) =>
    root.descendantsOfType("assignment").flatMap((node): AssignmentEntry[] => {
      // `a = b = 1` nests the second assignment in the right side of the first; it is read through the first.
      if (node!.parent!.type === "assignment") return [];
      const { targets, right } = assignmentTargets(node!);
      return right === null ? [] : targets.flatMap((target) => targetPairs(target, right).map(({ node: at, kind, name, value }) => ({ kind, target: at.text, name, value: valueOf(value), ...placeOf(at) })));
    })
  );
}

const TARGET_TYPES: ReadonlySet<string> = new Set(["identifier", "attribute", "subscript"]);

/** The source text of the one target that takes `dict` as the whole right side of its assignment, or `undefined` (A-262). */
function targetOf(dict: Node): string | undefined {
  let node = dict;
  while (node.parent?.type === "parenthesized_expression") node = node.parent;
  let assignment = node.parent;
  if (assignment?.type !== "assignment" || assignment.childForFieldName("right")?.id !== node.id) return undefined;
  while (assignment.parent?.type === "assignment") assignment = assignment.parent;
  const { targets, right } = assignmentTargets(assignment);
  const [target] = targets;
  return targets.length === 1 && TARGET_TYPES.has(target!.type) && targetPairs(target!, right!).length === 1 ? target!.text : undefined;
}

/** Every key and value pair of a dict literal, with the read values of the key and the value, the kind of the value and the dict's place (A-260 to A-262). */
export function getDictEntries(ast: PythonDocument): DictEntry[] {
  return withValues(ast, (root, read) =>
    root.descendantsOfType("pair").flatMap((pair): DictEntry[] => {
      const dict = pair!.parent!;
      // A dict comprehension holds its `key: value` as a pair too.
      if (dict.type !== "dictionary") return [];
      const value = pair!.childForFieldName("value")!;
      const target = targetOf(dict);
      return [
        {
          key: read(pair!.childForFieldName("key")!),
          value: { ...read(value), kind: valueOf(value).kind },
          ...placeOf(pair!),
          container: placeOf(dict),
          ...(target !== undefined && { target }),
        },
      ];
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

/**
 * The dotted package of the file at `path`, read as relative to the package root (A-227), or
 * `undefined` when a directory of the path is not a name Python can import.
 */
function packageOf(path: string | undefined): string[] | undefined {
  if (path === undefined) return undefined;
  const directories = path.split("/").filter((part) => part !== "" && part !== ".").slice(0, -1);
  return directories.every(isIdentifier) ? directories : undefined;
}

/** What the `from` clause of a relative import names, or `undefined` when the path cannot say (A-227). */
function absoluteModuleOf(base: string[] | undefined, level: number, module: string): string | undefined {
  if (base === undefined || level - 1 > base.length) return undefined;
  const parts = [...base.slice(0, base.length - (level - 1)), ...(module === "" ? [] : [module])];
  return parts.length === 0 ? undefined : parts.join(".");
}

/** Every module an import statement of the file loads, nested ones included (A-184, A-227). */
export function getImports(ast: PythonDocument): ImportEntry[] {
  const base = packageOf(ast.path);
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
      const level = prefix?.text.replace(/\s+/g, "").length ?? 0;
      const absoluteModule = level > 0 ? absoluteModuleOf(base, level, module) : undefined;
      return [
        {
          kind: "from",
          module,
          level,
          ...(absoluteModule !== undefined && { absoluteModule }),
          wildcard: node!.namedChildren.some((child) => child.type === "wildcard_import"),
          ...place,
          bindings: names.map((name) => bindingOf(name, (imported) => imported)),
        },
      ];
    })
  );
}

export const decoratorsOf = (decorated: Node | null): string[] =>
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
const CLASSES: ReadonlySet<string> = new Set(["class_definition"]);
const DEFINITIONS: ReadonlySet<string> = new Set(["function_definition", "class_definition"]);

/** One element of a parameter list: a parameter, or the `/` or the bare `*` that is not one. */
export type ParameterSlot = { node: Node; separator: "/" | "*" } | { node: Node; separator?: undefined; parameter: DefinitionParameter };

/** The elements of the parameter list of `definition`, in source order, with the kind of each parameter (A-224). */
export function parameterSlots(definition: Node): ParameterSlot[] {
  const items = (definition.childForFieldName("parameters")?.namedChildren ?? []).filter((item) => item.type !== "comment");
  const slash = items.findIndex((item) => item.type === "positional_separator");
  let keywordOnly = false;
  return items.map((node, index): ParameterSlot => {
    if (node.type === "positional_separator") return { node, separator: "/" };
    if (node.type === "keyword_separator") {
      keywordOnly = true;
      return { node, separator: "*" };
    }
    const typed = node.type === "typed_parameter" || node.type === "typed_default_parameter";
    const inner = node.type === "default_parameter" || node.type === "typed_default_parameter" ? node.childForFieldName("name")! : typed ? node.namedChild(0)! : node;
    const splat = inner.type === "list_splat_pattern" || inner.type === "dictionary_splat_pattern" ? inner : undefined;
    const annotation = typed ? node.childForFieldName("type")?.text : undefined;
    const value = node.childForFieldName("value")?.text;
    const kind: ParameterKind =
      splat?.type === "dictionary_splat_pattern"
        ? "var-keyword"
        : splat !== undefined
          ? "var-positional"
          : keywordOnly
            ? "keyword-only"
            : slash > index
              ? "positional-only"
              : "positional-or-keyword";
    if (splat?.type === "list_splat_pattern") keywordOnly = true;
    const name = (splat?.namedChild(0) ?? inner).text;
    return { node, parameter: { name, ...(annotation !== undefined && { annotation }), ...(value !== undefined && { default: value }), kind } };
  });
}

const parametersOf = (definition: Node): DefinitionParameter[] => parameterSlots(definition).flatMap((slot) => (slot.separator === undefined ? [slot.parameter] : []));

function method(node: Node, decorated: Node | null): MethodEntry {
  const name = node.childForFieldName("name")!;
  const body = node.childForFieldName("body");
  return {
    name: name.text,
    async: node.children.some((child) => child.type === "async"),
    decorators: decoratorsOf(decorated),
    ...placeOf(name),
    parameters: parametersOf(node),
    nested: body === null ? [] : entriesIn(body, DEFINITIONS),
  };
}

/** The plain names that a statement of the class body assigns, with or without an annotation (A-225). */
function attributesOf(body: Node): AttributeEntry[] {
  return body.namedChildren
    .filter((statement) => statement.type === "expression_statement")
    .flatMap((statement) => statement.namedChildren.filter((child) => child.type === "assignment"))
    .flatMap((assignment) => {
      const targets: Node[] = [];
      let current: Node | null = assignment;
      while (current?.type === "assignment") {
        targets.push(current.childForFieldName("left")!);
        current = current.childForFieldName("right");
      }
      const annotation = assignment.childForFieldName("type")?.text;
      return targets
        .filter((target) => target.type === "identifier")
        .map((target): AttributeEntry => ({
          name: target.text,
          ...(annotation !== undefined && { annotation }),
          ...(current !== null && { value: valueOf(current) }),
          ...placeOf(target),
        }));
    });
}

function classOf(node: Node, decorated: Node | null): ClassEntry {
  const name = node.childForFieldName("name")!;
  const body = node.childForFieldName("body");
  return {
    name: name.text,
    kind: "class",
    decorators: decoratorsOf(decorated),
    bases: (node.childForFieldName("superclasses")?.namedChildren ?? []).filter((base) => base.type !== "comment").map((base) => base.text),
    attributes: body === null ? [] : attributesOf(body),
    methods: body === null ? [] : definitionsIn(body, FUNCTIONS).map((found) => method(found.node, found.decorated)),
    nested: body === null ? [] : definitionsIn(body, CLASSES).map((found) => classOf(found.node, found.decorated)),
    ...placeOf(name),
  };
}

function entriesIn(container: Node, types: ReadonlySet<string>): DefinitionEntry[] {
  return definitionsIn(container, types).map(({ node, decorated }): DefinitionEntry => (node.type === "function_definition" ? { ...method(node, decorated), kind: "function" } : classOf(node, decorated)));
}

/** Every class and function of the top level, with decorators, parameters, attributes and nested definitions (A-185, A-224 to A-226). */
export function getDefinitions(ast: PythonDocument): DefinitionEntry[] {
  return withTree(ast.text, (root) => entriesIn(root, DEFINITIONS));
}
