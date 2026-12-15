import type { Node } from "web-tree-sitter";
import { withTree, type GoDocument } from "./ast.ts";
import { receiverBase } from "./syntax.ts";

export type ValueKind = "string" | "number" | "boolean" | "null" | "concatenation" | "call" | "identifier" | "other";
export type ReadValue = { kind: ValueKind; text: string; constant: boolean; value?: string | number };
/** What a name argument holds at the call when its function settles it: the read value of the assignment's right side, placed at the name the assignment writes (A-253). */
export type ResolvedValue = ReadValue & { line: number; column: number };
export type CallArgument = ReadValue & { resolved?: ResolvedValue; reaching?: ResolvedValue[] };
export type CallEntry = {
  callee: string;
  kind: "function" | "method" | "conversion";
  name: string;
  /** The text before the last `.` of a method's callee. */
  receiver?: string;
  /** The import path and member a callee resolves to through the file's imports, such as `os/exec.Command`. */
  qualified?: string;
  line: number;
  column: number;
  args: CallArgument[];
};
export type AssignmentValue = {
  kind: ValueKind;
  text: string;
  /** The decoded constant, present only when `kind` is `string`. */
  string?: string;
};
export type AssignmentEntry = {
  kind: "variable" | "constant" | "field" | "key";
  target: string;
  name: string;
  value: AssignmentValue;
  line: number;
  column: number;
};
export type SelectorEntry = { text: string; operand: string; name: string; qualified?: string; line: number; column: number };
export type ImportEntry = { path: string; name?: string; line: number; column: number };
export type ParameterEntry = { name?: string; type: string };
export type FieldEntry = { name: string; type: string; tag?: string; embedded: boolean; line: number; column: number };
export type MethodSpecEntry = { name: string; parameters: ParameterEntry[]; results: ParameterEntry[]; line: number; column: number };
export type CompositeFieldEntry = { kind: "field" | "key"; name: string; value: ReadValue; line: number; column: number };
export type CompositeLiteralEntry = {
  /** The type as written, without the `&` of `&T{}`; absent when the literal's type is elided and cannot be read. */
  type?: string;
  /** The import path and member the type resolves to, such as `net/http.Client`. */
  qualified?: string;
  fields: CompositeFieldEntry[];
  /** The number of elements written without a key. */
  positional: number;
  line: number;
  column: number;
};
/** Set on a type declared inside a function: `function` is the enclosing `Name` or `Type.Name`, absent in a function literal no declaration holds. */
export type LocalType = { local?: true; function?: string };
export type DeclarationEntry =
  | ({ kind: "struct"; name: string; fields: FieldEntry[]; line: number; column: number } & LocalType)
  | ({ kind: "interface"; name: string; methods: MethodSpecEntry[]; embeds: string[]; line: number; column: number } & LocalType)
  | ({ kind: "type" | "alias"; name: string; type: string; line: number; column: number } & LocalType)
  | { kind: "func"; name: string; parameters: ParameterEntry[]; results: ParameterEntry[]; line: number; column: number }
  | {
      kind: "method";
      name: string;
      receiver: { name?: string; type: string; pointer: boolean };
      parameters: ParameterEntry[];
      results: ParameterEntry[];
      line: number;
      column: number;
    };

interface Reader {
  read: (node: Node) => ReadValue;
  isConstant: (node: Node) => boolean;
  /** The string a constant string expression folds to, or undefined when it is not one. */
  fold: (node: Node) => string | undefined;
}

const ESCAPES: Record<string, string> = { a: "\x07", b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", "\\": "\\", "'": "'", '"': '"' };

function placeOf(node: Node): { line: number; column: number } {
  return { line: node.startPosition.row + 1, column: node.startPosition.column + 1 };
}

function decode(body: string): string {
  return body.replace(/\\(u[0-9a-fA-F]{4}|U[0-9a-fA-F]{8}|x[0-9a-fA-F]{2}|[0-7]{3}|.)/gs, (_, escape: string) => {
    if (/^[uUx]./.test(escape)) return String.fromCodePoint(parseInt(escape.slice(1), 16));
    if (/^[0-7]{3}$/.test(escape)) return String.fromCharCode(parseInt(escape, 8));
    return ESCAPES[escape] ?? escape;
  });
}

/** The text a string literal holds: escapes decoded for an interpreted string, carriage returns dropped from a raw one. */
function stringValue(node: Node): string | undefined {
  if (node.type === "interpreted_string_literal") return decode(node.text.slice(1, -1));
  if (node.type === "raw_string_literal") return node.text.slice(1, -1).replaceAll("\r", "");
  return undefined;
}

function hexFloat(text: string): number {
  const [mantissa, exponent] = text.slice(2).toLowerCase().split("p") as [string, string];
  const [whole = "", fraction = ""] = mantissa.split(".");
  const digits = parseInt((whole + fraction) || "0", 16);
  return digits * 2 ** (Number(exponent) - 4 * fraction.length);
}

function literalValue(node: Node): string | number | undefined {
  const text = node.text.replaceAll("_", "");
  switch (node.type) {
    case "interpreted_string_literal":
    case "raw_string_literal":
      return stringValue(node);
    case "int_literal":
      return /^0[0-7]+$/.test(text) ? parseInt(text, 8) : Number(text);
    case "float_literal":
      return /^0[xX]/.test(text) ? hexFloat(text) : Number(text);
    default:
      return undefined;
  }
}

const CONSTANT_LITERALS: ReadonlySet<string> = new Set([
  "interpreted_string_literal",
  "raw_string_literal",
  "int_literal",
  "float_literal",
  "imaginary_literal",
  "rune_literal",
]);

/** The value of every `const` name of the file, top level or in a function; the first declaration of a name wins. */
function constants(root: Node): Map<string, Node> {
  const found = new Map<string, Node>();
  for (const spec of root.descendantsOfType("const_spec")) {
    const names = spec!.childrenForFieldName("name").filter((name) => name.isNamed);
    const values = spec!.childForFieldName("value")?.namedChildren.filter((child) => child.type !== "comment") ?? [];
    names.forEach((name, index) => {
      const value = values[index];
      if (value !== undefined && !found.has(name.text)) found.set(name.text, value);
    });
  }
  return found;
}

const firstNamed = (node: Node) => node.namedChildren.find((child) => child.type !== "comment");

function reader(root: Node): Reader {
  const consts = constants(root);

  function resolve(node: Node, followed: Set<string> = new Set()): Node {
    if (node.type !== "identifier" || followed.has(node.text)) return node;
    const value = consts.get(node.text);
    if (value === undefined) return node;
    followed.add(node.text);
    return resolve(value, followed);
  }

  // `seen` holds the resolved nodes being expanded, so a value that leads back to itself is not constant.
  function isConstant(node: Node, seen: Set<number>): boolean {
    const value = resolve(node);
    if (seen.has(value.id)) return false;
    seen.add(value.id);
    try {
      if (CONSTANT_LITERALS.has(value.type)) return true;
      if (value.type === "parenthesized_expression") return isConstant(value.namedChildren.find((child) => child.type !== "comment")!, seen);
      if (value.type === "binary_expression" && value.childForFieldName("operator")?.text === "+") {
        return isConstant(value.childForFieldName("left")!, seen) && isConstant(value.childForFieldName("right")!, seen);
      }
      return false;
    } finally {
      seen.delete(value.id);
    }
  }

  function fold(node: Node, seen: Set<number> = new Set()): string | undefined {
    const value = resolve(node);
    if (seen.has(value.id)) return undefined;
    seen.add(value.id);
    try {
      if (value.type === "parenthesized_expression") return fold(firstNamed(value)!, seen);
      if (value.type === "binary_expression" && value.childForFieldName("operator")?.text === "+") {
        const left = fold(value.childForFieldName("left")!, seen);
        const right = left === undefined ? undefined : fold(value.childForFieldName("right")!, seen);
        return right === undefined ? undefined : left + right;
      }
      return stringValue(value);
    } finally {
      seen.delete(value.id);
    }
  }

  const self: Reader = {
    read(node) {
      const value = literalValue(resolve(node));
      return { kind: valueOf(node, self).kind, text: node.text, constant: isConstant(node, new Set()), ...(value !== undefined && { value }) };
    },
    isConstant: (node) => isConstant(node, new Set()),
    fold: (node) => fold(node),
  };
  return self;
}

// Predeclared functions and types: a bare call of one never comes from a `.` import.
const PREDECLARED = new Set(
  (
    "append cap clear close complex copy delete imag len make max min new panic print println real recover " +
    "any bool byte comparable complex64 complex128 error float32 float64 int int8 int16 int32 int64 rune string uint uint8 uint16 uint32 uint64 uintptr"
  ).split(" "),
);
const TYPE_LITERALS = new Set(["array_type", "slice_type", "map_type", "channel_type", "function_type", "struct_type", "interface_type", "parenthesized_type", "pointer_type"]);

/** What an import binds: its alias, or the last element of its path without a final `/vN` or a `gopkg.in` `.vN` suffix; `_` and `.` bind no name. */
function boundName(path: string, alias: string | undefined): string | undefined {
  if (alias !== undefined) return alias === "_" || alias === "." ? undefined : alias;
  const elements = path.split("/");
  if (elements.length > 1 && /^v\d+$/.test(elements.at(-1)!)) elements.pop();
  const last = elements.at(-1)!;
  return elements[0] === "gopkg.in" ? last.replace(/\.v\d+$/, "") : last;
}

interface Scope {
  imports: Map<string, string>;
  dot: string[];
  declared: Set<string>;
}

function scopeOf(root: Node): Scope {
  const imports = new Map<string, string>();
  const dot: string[] = [];
  for (const spec of root.descendantsOfType("import_spec")) {
    const path = stringValue(spec!.childForFieldName("path")!) ?? "";
    const alias = spec!.childForFieldName("name")?.text;
    if (alias === ".") dot.push(path);
    const name = boundName(path, alias);
    if (name !== undefined && !imports.has(name)) imports.set(name, path);
  }
  const declared = new Set<string>();
  for (const node of root.namedChildren) {
    if (node.type === "function_declaration") declared.add(node.childForFieldName("name")!.text);
    else if (node.type === "type_declaration") node.descendantsOfType(["type_spec", "type_alias"]).forEach((spec) => declared.add(spec!.childForFieldName("name")!.text));
    else if (node.type === "var_declaration" || node.type === "const_declaration") {
      node.descendantsOfType(["var_spec", "const_spec"]).forEach((spec) => spec!.childrenForFieldName("name").filter((name) => name.isNamed).forEach((name) => declared.add(name.text)));
    }
  }
  return { imports, dot, declared };
}

/** The callee without its type arguments, so `New[int]` reads as `New`. */
function withoutTypeArguments(callee: Node): Node {
  let node = callee;
  for (;;) {
    if (node.type === "index_expression") node = node.childForFieldName("operand")!;
    else if (node.type === "generic_type") node = node.childForFieldName("type")!;
    else return node;
  }
}

/** The kind, name and receiver of a call, and the import path and member it resolves to (A-247, A-248). */
function describeCallee(callee: Node, scope: Scope): Pick<CallEntry, "kind" | "name" | "receiver" | "qualified"> {
  const head = withoutTypeArguments(callee);
  const inner = head.type === "parenthesized_expression" ? firstNamed(head) : undefined;
  if (TYPE_LITERALS.has(head.type) || (inner?.type === "unary_expression" && inner.childForFieldName("operator")?.text === "*")) {
    return { kind: "conversion", name: callee.text };
  }
  const member = head.type === "selector_expression" ? head.childForFieldName("field")! : head.type === "qualified_type" ? head.childForFieldName("name")! : undefined;
  const operand = head.type === "selector_expression" ? head.childForFieldName("operand")! : head.type === "qualified_type" ? head.childForFieldName("package")! : undefined;
  if (member === undefined || operand === undefined) {
    const name = head.text;
    const path = head.type === "identifier" || head.type === "type_identifier" ? scope.dot[0] : undefined;
    const bare = scope.dot.length === 1 && path !== undefined && !scope.declared.has(name) && !PREDECLARED.has(name);
    return { kind: "function", name, ...(bare && { qualified: `${path}.${name}` }) };
  }
  const path = operand.type === "identifier" || operand.type === "package_identifier" ? scope.imports.get(operand.text) : undefined;
  if (path !== undefined) return { kind: "function", name: member.text, qualified: `${path}.${member.text}` };
  return { kind: "method", name: member.text, receiver: operand.text };
}

const FUNCTIONS: ReadonlySet<string> = new Set(["function_declaration", "method_declaration", "func_literal"]);

function enclosingFunction(node: Node): Node | undefined {
  for (let up = node.parent; up !== null; up = up.parent) if (FUNCTIONS.has(up.type)) return up;
  return undefined;
}

const defines = (node: Node) => node.children.some((child) => child.type === ":=");
const nameIn = (list: Node | null, name: string) => list?.namedChildren.find((child) => child.type === "identifier" && child.text === name);

/** The specs of a `var` or `const` declaration, grouped or not. */
const specsOf = (declaration: Node) =>
  declaration.namedChildren.flatMap((child) => (child.type.endsWith("_spec_list") ? child.namedChildren : [child])).filter((spec) => spec.type === "var_spec" || spec.type === "const_spec");

/** The name a statement declares, when it is a `:=` or a `var` or `const` declaration. */
function declaredBy(statement: Node, name: string): Node | undefined {
  if (statement.type === "short_var_declaration") return nameIn(statement.childForFieldName("left"), name);
  if (statement.type !== "var_declaration" && statement.type !== "const_declaration") return undefined;
  return specsOf(statement)
    .flatMap((spec) => spec.childrenForFieldName("name"))
    .find((identifier) => identifier.text === name);
}

/** The parameter, receiver or named result of `fn` called `name`. */
function parameterOf(fn: Node, name: string): Node | undefined {
  for (const field of ["receiver", "parameters", "result"]) {
    const list = fn.childForFieldName(field);
    if (list?.type !== "parameter_list") continue;
    for (const declaration of list.namedChildren) {
      const found = declaration.childrenForFieldName("name").find((identifier) => identifier.text === name);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** The names a header declares for what follows it: an `if`, `switch`, `for` or `range` clause, a type switch alias or a receive. */
function headerDeclaration(owner: Node, child: Node, name: string): Node | undefined {
  const initializer = owner.childForFieldName("initializer");
  if (initializer !== null && initializer.id !== child.id) {
    const found = declaredBy(initializer, name);
    if (found !== undefined) return found;
  }
  if (owner.type === "for_statement") {
    const clause = owner.namedChildren.find((candidate) => candidate.type === "for_clause" || candidate.type === "range_clause");
    if (clause?.type === "for_clause" && child.id === owner.childForFieldName("body")?.id) return headerDeclaration(clause, child, name);
    if (clause?.type === "range_clause" && child.id !== clause.id && defines(clause)) return nameIn(clause.childForFieldName("left"), name);
  }
  if (owner.type === "type_switch_statement" && child.type.endsWith("_case")) return nameIn(owner.childForFieldName("alias"), name);
  const communication = owner.type === "communication_case" ? owner.childForFieldName("communication") : null;
  if (communication?.type === "receive_statement" && communication.id !== child.id && defines(communication)) return nameIn(communication.childForFieldName("left"), name);
  return undefined;
}

const HEADERS: ReadonlySet<string> = new Set(["if_statement", "expression_switch_statement", "type_switch_statement", "for_clause"]);

/**
 * The identifier that declares the variable `id` names, as Go scopes it: a declaration counts from the end of its
 * statement, and a name an inner block declares is another variable. Undefined for a package-level name (A-254).
 */
function declarationOf(id: Node): Node | undefined {
  const name = id.text;
  const owner = id.parent?.type === "expression_list" ? id.parent.parent : id.parent;
  const defining = owner !== null && owner !== undefined && (owner.type === "short_var_declaration" || owner.type === "var_spec" || owner.type === "const_spec" || ((owner.type === "range_clause" || owner.type === "receive_statement") && defines(owner)) || owner.type === "type_switch_statement");
  if (defining && owner.type !== "short_var_declaration") return id;
  // A `:=` in the header of an `if`, `switch` or `for` opens the scope of that statement, so it always declares a new variable.
  if (defining && owner.parent !== null && HEADERS.has(owner.parent.type)) return id;
  let child: Node = id;
  for (let up = id.parent; up !== null; child = up, up = up.parent) {
    if (up.type === "statement_list") {
      for (const statement of up.namedChildren) {
        if (statement.endIndex > child.startIndex) break;
        const found = declaredBy(statement, name);
        if (found !== undefined) return found;
      }
      // A `:=` that names nothing the block declared before it declares a new variable, unless the block is a function's body and `name` is one of its parameters.
      if (defining && owner.parent?.id === up.id) {
        const fn = up.parent?.parent;
        return (fn !== null && fn !== undefined && FUNCTIONS.has(fn.type) ? parameterOf(fn, name) : undefined) ?? id;
      }
    } else if (FUNCTIONS.has(up.type)) {
      const found = parameterOf(up, name);
      if (found !== undefined) return found;
    } else if (up.type === "source_file") return undefined;
    else {
      const found = headerDeclaration(up, child, name);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/** How a use of a name writes it: through `&`, which can reach it later, or by an assignment (A-255). */
function writeOf(id: Node): "address" | "assign" | undefined {
  let use = id;
  while (use.parent?.type === "parenthesized_expression") use = use.parent;
  const parent = use.parent;
  if (parent === null) return undefined;
  if (parent.type === "inc_statement" || parent.type === "dec_statement") return "assign";
  if (parent.type === "unary_expression" && parent.child(0)?.type === "&") return "address";
  const owner = parent.type === "expression_list" ? parent.parent : null;
  const writes = ["assignment_statement", "short_var_declaration", "range_clause", "receive_statement"];
  return owner !== null && writes.includes(owner.type) && owner.childForFieldName("left")?.id === parent.id ? "assign" : undefined;
}

const within = (node: Node, outer: Node) => outer.startIndex <= node.startIndex && node.endIndex <= outer.endIndex;

/**
 * The value a name argument holds at the call when the function alone settles it (A-253): the right side of the last plain assignment
 * among the statements of the function's own body, unless any other write can reach the call (A-254, A-255).
 */
function resolveArgument(arg: Node, call: Node, readers: Reader): ResolvedValue | undefined {
  const fn = enclosingFunction(call);
  if (arg.type !== "identifier" || fn === undefined) return undefined;
  const variable = declarationOf(arg);
  if (variable === undefined || !within(variable, fn)) return undefined;

  const statements = fn.childForFieldName("body")?.namedChildren.find((child) => child.type === "statement_list")?.namedChildren ?? [];
  const holder = statements.find((statement) => within(call, statement));
  if (holder === undefined) return undefined;
  let settled: (Pair & { end: number }) | undefined;
  for (const statement of statements) {
    if (statement.endIndex > holder.startIndex) break;
    const found = statement.type === "var_declaration" || statement.type === "const_declaration" ? specsOf(statement).flatMap(pairsOf) : pairsOf(statement);
    for (const pair of found) {
      if (pair.target.type === "identifier" && pair.target.text === arg.text && declarationOf(pair.target)?.startIndex === variable.startIndex) settled = { ...pair, end: statement.endIndex };
    }
  }
  if (settled === undefined) return undefined;
  const { end } = settled;

  const own = new Set(statements.map((statement) => statement.id));
  const writes = fn.descendantsOfType("identifier").flatMap((id) => {
    if (id!.text !== arg.text || id!.startIndex === variable.startIndex) return [];
    const kind = writeOf(id!);
    if (kind === undefined || declarationOf(id!)?.startIndex !== variable.startIndex) return [];
    const statement = id!.parent?.type === "expression_list" ? id!.parent.parent! : undefined;
    const plain = statement !== undefined && own.has(statement.id) && pairsOf(statement).length > 0;
    // A write through `&` or inside a function literal can happen whenever the literal or the pointer is used, so it counts wherever it is before the call.
    const closure = enclosingFunction(id!);
    return plain ? [] : [{ at: id!.startIndex, anywhere: kind === "address" || closure?.id !== fn.id }];
  });
  if (writes.some((write) => write.at < call.startIndex && (write.anywhere || write.at >= end))) return undefined;
  for (let up = call.parent; up !== null && up.id !== fn.id; up = up.parent) {
    if (up.type === "for_statement" && writes.some((write) => up!.startIndex <= write.at && write.at < up!.endIndex)) return undefined;
  }
  const labelled = fn.descendantsOfType("labeled_statement").some((label) => enclosingFunction(label!)?.id === fn.id && end <= label!.startIndex && label!.startIndex < call.startIndex);
  if (labelled) return undefined;
  return { ...readers.read(settled.value), ...placeOf(settled.target) };
}

/** The statement a write of `id` belongs to, and the pair it writes when that statement pairs it with a value (A-244). */
function writtenPair(id: Node): { statement: Node; pair?: Pair } | undefined {
  const parent = id.parent;
  if (parent?.type === "var_spec" || parent?.type === "const_spec") return { statement: parent, pair: pairsOf(parent).find((pair) => pair.target.id === id.id) };
  if (parent?.type !== "expression_list" || parent.parent === null) return undefined;
  const statement = parent.parent;
  // A `range` or a receive writes the name without a value to pair, so it has a statement and no pair.
  const paired = statement.type === "assignment_statement" || statement.type === "short_var_declaration";
  return { statement, pair: paired ? pairsOf(statement).find((pair) => pair.target.id === id.id) : undefined };
}

/** The statement of a body that holds a write: the statement itself, or the `var` or `const` declaration of a spec. */
function statementOf(written: Node): Node | null {
  if (written.type !== "var_spec" && written.type !== "const_spec") return written;
  const up = written.parent;
  return up?.type.endsWith("_spec_list") ? up.parent : up;
}

/**
 * Every value that can reach a name argument when no single assignment settles it (A-267, after A-266): one element for each plain
 * assignment to the variable that runs before the call, in source order, when every write of it in the function is a plain assignment,
 * one of them is a statement of the function's own body before the call, and no loop, label, pointer or function literal can bring
 * another value.
 */
function reachingOf(arg: Node, call: Node, readers: Reader): ResolvedValue[] | undefined {
  const fn = enclosingFunction(call);
  if (arg.type !== "identifier" || fn === undefined) return undefined;
  const variable = declarationOf(arg);
  if (variable === undefined || !within(variable, fn) || parameterOf(fn, arg.text)?.startIndex === variable.startIndex) return undefined;

  const body = fn.childForFieldName("body")?.namedChildren.find((child) => child.type === "statement_list")?.namedChildren ?? [];
  const own = new Set(body.map((statement) => statement.id));
  const reaching: { pair: Pair; own: boolean }[] = [];
  for (const id of fn.descendantsOfType("identifier")) {
    if (id!.text !== arg.text || declarationOf(id!)?.startIndex !== variable.startIndex) continue;
    const declares = id!.startIndex === variable.startIndex;
    if (!declares && writeOf(id!) === undefined) continue;
    const written = writtenPair(id!);
    // A `var x T` declares the zero value and writes nothing a later read could miss.
    if (declares && written?.statement.type === "var_spec" && written.statement.childForFieldName("value") === null) continue;
    if (written?.pair === undefined || enclosingFunction(id!)?.id !== fn.id) return undefined;
    for (let up = call.parent; up !== null && up.id !== fn.id; up = up.parent) if (up.type === "for_statement" && within(id!, up)) return undefined;
    const holdsCall = written.statement.startIndex <= call.startIndex && call.endIndex <= written.statement.endIndex;
    if (!holdsCall && written.statement.endIndex <= call.startIndex) {
      reaching.push({ pair: written.pair, own: own.has(statementOf(written.statement)?.id ?? -1) });
    }
  }
  if (!reaching.some((write) => write.own)) return undefined;
  if (fn.descendantsOfType("labeled_statement").some((label) => enclosingFunction(label!)?.id === fn.id && label!.startIndex < call.startIndex)) return undefined;
  return reaching.map(({ pair }) => ({ ...readers.read(pair.value), ...placeOf(pair.target) }));
}

/** Every call and every conversion written like one whose callee is written as `callee`, or every one when omitted (A-213). */
export function calls(ast: GoDocument, callee?: string): CallEntry[] {
  return withTree(ast.text, (root) => {
    const readers = reader(root);
    const scope = scopeOf(root);
    return root.descendantsOfType(["call_expression", "type_conversion_expression"]).flatMap((node) => {
      const isCall = node!.type === "call_expression";
      const calleeNode = node!.childForFieldName(isCall ? "function" : "type")!;
      const found = calleeNode.text;
      if (callee !== undefined && found !== callee) return [];
      const args = isCall ? (node!.childForFieldName("arguments")?.namedChildren ?? []) : [node!.childForFieldName("operand")!];
      const traced = (arg: Node): CallArgument => {
        const resolved = resolveArgument(arg, node!, readers);
        const reaching = resolved === undefined ? reachingOf(arg, node!, readers) : undefined;
        return { ...readers.read(arg), ...(resolved !== undefined && { resolved }), ...(reaching !== undefined && { reaching }) };
      };
      return [{ callee: found, ...describeCallee(calleeNode, scope), ...placeOf(node!), args: args.filter((arg) => arg.type !== "comment").map(traced) }];
    });
  });
}

const NUMBER_LITERALS = new Set(["int_literal", "float_literal", "imaginary_literal", "rune_literal"]);

function isName(node: Node): boolean {
  if (node.type === "identifier" || node.type === "iota") return true;
  return node.type === "selector_expression" && isName(node.childForFieldName("operand")!);
}

/** The value of an assignment, by its syntax alone (A-245). */
function valueOf(node: Node, { isConstant, fold }: Reader): AssignmentValue {
  const text = node.text;
  let value = node;
  while (value.type === "parenthesized_expression") value = firstNamed(value)!;
  if (value.type === "interpreted_string_literal" || value.type === "raw_string_literal") return { kind: "string", text, string: fold(value)! };
  if (NUMBER_LITERALS.has(value.type)) return { kind: "number", text };
  if (value.type === "true" || value.type === "false") return { kind: "boolean", text };
  if (value.type === "nil") return { kind: "null", text };
  if (value.type === "call_expression" || value.type === "type_conversion_expression") return { kind: "call", text };
  if (isName(value)) return { kind: "identifier", text };
  if (value.type === "binary_expression" && value.childForFieldName("operator")?.text === "+") {
    const folded = fold(value);
    if (folded !== undefined) return { kind: "string", text, string: folded };
    return { kind: isConstant(value) ? "other" : "concatenation", text };
  }
  return { kind: "other", text };
}

/** The last identifier of what receives a value: the field of a selector, the base of an index or a dereference. */
function lastIdentifier(target: Node): string {
  switch (target.type) {
    case "selector_expression":
      return target.childForFieldName("field")!.text;
    case "index_expression":
    case "unary_expression":
      return lastIdentifier(target.childForFieldName("operand")!);
    case "parenthesized_expression":
      return lastIdentifier(firstNamed(target)!);
    default:
      return target.text;
  }
}

/** The key and value of a keyed element of a composite literal; an identifier key is a `field`, any other a `key` (A-244). */
function keyedElement(node: Node): { kind: "field" | "key"; name: string; key: Node; value: Node } {
  const key = firstNamed(node.childForFieldName("key")!)!;
  return { kind: key.type === "identifier" ? "field" : "key", name: stringValue(key) ?? key.text, key, value: firstNamed(node.childForFieldName("value")!)! };
}

function assignmentTarget(target: Node): { kind: AssignmentEntry["kind"]; name: string } {
  if (target.type === "selector_expression") return { kind: "field", name: lastIdentifier(target) };
  if (target.type === "index_expression") {
    const decoded = stringValue(target.childForFieldName("index")!);
    if (decoded !== undefined) return { kind: "key", name: decoded };
  }
  return { kind: "variable", name: lastIdentifier(target) };
}

type Pair = { target: Node; value: Node };

/** The targets a var or const spec, a `:=` or a plain `=` statement writes, each with the value it receives; one value goes to every target (A-244). */
function pairsOf(node: Node): Pair[] {
  const isSpec = node.type === "var_spec" || node.type === "const_spec";
  if (node.type === "assignment_statement" && node.childForFieldName("operator")?.text !== "=") return [];
  const targets = isSpec ? node.childrenForFieldName("name").filter((name) => name.isNamed) : (node.childForFieldName("left")?.namedChildren ?? []);
  const values = (isSpec ? node.childForFieldName("value") : node.childForFieldName("right"))?.namedChildren.filter((child) => child.type !== "comment") ?? [];
  if (values.length === 0 || (values.length !== targets.length && values.length !== 1)) return [];
  return targets.flatMap((target, index) => (target.type === "comment" || target.text === "_" ? [] : [{ target, value: values[values.length === 1 ? 0 : index]! }]));
}

/** Every value the file binds to a name, a field or a key (A-244). */
export function getAssignments(ast: GoDocument): AssignmentEntry[] {
  return withTree(ast.text, (root) => {
    const readers = reader(root);
    const entry = (kind: AssignmentEntry["kind"], target: Node, name: string, value: Node): AssignmentEntry => ({
      kind,
      target: target.text,
      name,
      value: valueOf(value, readers),
      ...placeOf(target),
    });
    return root.descendantsOfType(["var_spec", "const_spec", "short_var_declaration", "assignment_statement", "keyed_element"]).flatMap((node): AssignmentEntry[] => {
      if (node!.type === "keyed_element") {
        const keyed = keyedElement(node!);
        return [entry(keyed.kind, keyed.key, keyed.name, keyed.value)];
      }
      const isSpec = node!.type === "var_spec" || node!.type === "const_spec";
      return pairsOf(node!).map(({ target, value }) => {
        const found = isSpec ? { kind: node!.type === "const_spec" ? ("constant" as const) : ("variable" as const), name: target.text } : assignmentTarget(target);
        return entry(found.kind, target, found.name, value);
      });
    });
  });
}

const SEQUENCE_TYPES = new Set(["slice_type", "array_type", "implicit_length_array_type"]);

/** The type node of a literal: the one it is written with, or for an elided literal the element or key type of the literal around it (A-251). */
function literalType(literal: Node): Node | undefined {
  if (literal.type === "composite_literal") return literal.childForFieldName("type") ?? undefined;
  const element = literal.parent;
  const owner = element?.parent;
  const container = owner?.type === "keyed_element" ? owner.parent : owner;
  if (element?.type !== "literal_element" || container?.type !== "literal_value") return undefined;
  const outer = literalType(container.parent?.type === "composite_literal" ? container.parent : container);
  let type: Node | null | undefined;
  if (outer?.type === "map_type") type = outer.childForFieldName(owner!.type === "keyed_element" && owner!.childForFieldName("key")!.id === element.id ? "key" : "value");
  else if (outer !== undefined && SEQUENCE_TYPES.has(outer.type)) type = outer.childForFieldName("element");
  while (type?.type === "pointer_type") type = type.namedChildren[0];
  return type ?? undefined;
}

/** Every composite literal of the file, with its type and its keyed fields (A-251). */
export function getCompositeLiterals(ast: GoDocument): CompositeLiteralEntry[] {
  return withTree(ast.text, (root) => {
    const readers = reader(root);
    const scope = scopeOf(root);
    return root
      .descendantsOfType(["composite_literal", "literal_value"])
      .filter((node) => node!.type === "composite_literal" || node!.parent?.type === "literal_element")
      .map((node): CompositeLiteralEntry => {
        const type = literalType(node!);
        const qualified = type === undefined ? undefined : describeCallee(type, scope).qualified;
        const body = node!.type === "composite_literal" ? node!.childForFieldName("body")! : node!;
        const elements = body.namedChildren;
        return {
          ...(type !== undefined && { type: type.text }),
          ...(qualified !== undefined && { qualified }),
          fields: elements
            .filter((element) => element.type === "keyed_element")
            .map((element) => {
              const keyed = keyedElement(element);
              return { kind: keyed.kind, name: keyed.name, value: readers.read(keyed.value), ...placeOf(keyed.key) };
            }),
          positional: elements.filter((element) => element.type === "literal_element").length,
          ...placeOf(node!),
        };
      });
  });
}

/** Whether a selector is what a call calls, read through type arguments such as `pkg.New[int]`. */
function isCallee(selector: Node): boolean {
  let node = selector;
  while (node.parent?.type === "index_expression" && node.parent.childForFieldName("operand")?.id === node.id) node = node.parent;
  return node.parent?.type === "call_expression" && node.parent.childForFieldName("function")?.id === node.id;
}

/**
 * Every selector expression that is not what a call calls, written as `selector` or every one when omitted (A-256): a package
 * member such as `crypto.MD5`, a field or a method value, with `qualified` when an import binds its operand (A-257, A-258).
 */
export function getSelectors(ast: GoDocument, selector?: string): SelectorEntry[] {
  return withTree(ast.text, (root) => {
    const scope = scopeOf(root);
    return root.descendantsOfType("selector_expression").flatMap((node): SelectorEntry[] => {
      if (isCallee(node!) || (selector !== undefined && node!.text !== selector)) return [];
      const operand = node!.childForFieldName("operand")!;
      const name = node!.childForFieldName("field")!.text;
      const path = operand.type === "identifier" ? scope.imports.get(operand.text) : undefined;
      return [{ text: node!.text, operand: operand.text, name, ...(path !== undefined && { qualified: `${path}.${name}` }), ...placeOf(node!) }];
    });
  });
}

/** Every import of the file, from every import declaration (A-214). */
export function getImports(ast: GoDocument): ImportEntry[] {
  return withTree(ast.text, (root) =>
    root.descendantsOfType("import_spec").map((spec) => {
      const name = spec!.childForFieldName("name");
      return {
        path: stringValue(spec!.childForFieldName("path")!) ?? "",
        ...(name !== null && { name: name.text }),
        ...placeOf(spec!),
      };
    })
  );
}

function parametersOf(list: Node | null): ParameterEntry[] {
  if (list === null) return [];
  // A result may be one unparenthesized type.
  if (list.type !== "parameter_list") return [{ type: list.text }];
  return list.namedChildren.flatMap((parameter) => {
    if (parameter.type !== "parameter_declaration" && parameter.type !== "variadic_parameter_declaration") return [];
    const type = (parameter.type === "variadic_parameter_declaration" ? "..." : "") + parameter.childForFieldName("type")!.text;
    const names = parameter.childrenForFieldName("name").filter((name) => name.isNamed);
    return names.length === 0 ? [{ type }] : names.map((name) => ({ name: name.text, type }));
  });
}

/** The type name an embedded field takes as its name: no `*`, package or type arguments. */
function embeddedName(type: Node): string {
  switch (type.type) {
    case "pointer_type":
      return embeddedName(type.namedChildren[0]!);
    case "generic_type":
      return embeddedName(type.childForFieldName("type")!);
    case "qualified_type":
      return type.childForFieldName("name")!.text;
    default:
      return type.text;
  }
}

function fieldsOf(struct: Node): FieldEntry[] {
  return (struct.namedChildren.find((child) => child.type === "field_declaration_list")?.namedChildren ?? [])
    .filter((field) => field.type === "field_declaration")
    .flatMap((field): FieldEntry[] => {
      const type = field.childForFieldName("type")!;
      const tagNode = field.childForFieldName("tag");
      const tag = tagNode === null ? {} : { tag: stringValue(tagNode) ?? "" };
      const names = field.childrenForFieldName("name").filter((name) => name.isNamed);
      if (names.length > 0) {
        return names.map((name) => ({ name: name.text, type: type.text, ...tag, embedded: false, ...placeOf(name) }));
      }
      // An embedded field's type is written as is, `*` included, so it starts at the field.
      const written = field.text.slice(0, type.endIndex - field.startIndex);
      return [{ name: embeddedName(type), type: written, ...tag, embedded: true, ...placeOf(field) }];
    });
}

function interfaceParts(iface: Node): { methods: MethodSpecEntry[]; embeds: string[] } {
  const methods: MethodSpecEntry[] = [];
  const embeds: string[] = [];
  for (const member of iface.namedChildren) {
    if (member.type === "type_elem") embeds.push(member.text);
    else if (member.type === "method_elem") {
      const name = member.childForFieldName("name")!;
      methods.push({
        name: name.text,
        parameters: parametersOf(member.childForFieldName("parameters")),
        results: parametersOf(member.childForFieldName("result")),
        ...placeOf(name),
      });
    }
  }
  return { methods, embeds };
}

function receiverOf(list: Node): { name?: string; type: string; pointer: boolean } {
  const parameter = list.namedChildren.find((child) => child.type === "parameter_declaration")!;
  const name = parameter.childForFieldName("name");
  const type = parameter.childForFieldName("type")!;
  const pointer = type.type === "pointer_type";
  const named = pointer ? type.namedChildren[0]! : type;
  const bare = named.type === "generic_type" ? named.childForFieldName("type")! : named;
  return { ...(name !== null && { name: name.text }), type: bare.text, pointer };
}

/** The types a type declaration declares; `extra` marks the ones declared inside a function (A-252). */
function typeEntries(declaration: Node, extra: LocalType): DeclarationEntry[] {
  return declaration.namedChildren.flatMap((spec): DeclarationEntry[] => {
    if (spec.type !== "type_spec" && spec.type !== "type_alias") return [];
    const type = spec.childForFieldName("type")!;
    const name = spec.childForFieldName("name")!;
    const place = placeOf(name);
    if (spec.type === "type_alias") return [{ kind: "alias", name: name.text, type: type.text, ...extra, ...place }];
    if (type.type === "struct_type") return [{ kind: "struct", name: name.text, fields: fieldsOf(type), ...extra, ...place }];
    if (type.type === "interface_type") return [{ kind: "interface", name: name.text, ...interfaceParts(type), ...extra, ...place }];
    return [{ kind: "type", name: name.text, type: type.text, ...extra, ...place }];
  });
}

/** Every struct, interface, function, method, defined type and alias declared at the top level or inside a function (A-215, A-252). */
export function getDeclarations(ast: GoDocument): DeclarationEntry[] {
  return withTree(ast.text, (root) => {
    const local = (scope: Node | null, enclosing?: string) =>
      scope === null ? [] : scope.descendantsOfType("type_declaration").flatMap((declaration) => typeEntries(declaration!, { local: true, ...(enclosing !== undefined && { function: enclosing }) }));
    return root.namedChildren.flatMap((node): DeclarationEntry[] => {
      if (node.type === "function_declaration" || node.type === "method_declaration") {
        const name = node.childForFieldName("name")!;
        const common = {
          name: name.text,
          parameters: parametersOf(node.childForFieldName("parameters")),
          results: parametersOf(node.childForFieldName("result")),
          ...placeOf(name),
        };
        const body = node.childForFieldName("body");
        if (node.type === "function_declaration") return [{ kind: "func", ...common }, ...local(body, name.text)];
        return [{ kind: "method", receiver: receiverOf(node.childForFieldName("receiver")!), ...common }, ...local(body, `${receiverBase(node)}.${name.text}`)];
      }
      if (node.type === "type_declaration") return typeEntries(node, {});
      return node.type === "var_declaration" || node.type === "const_declaration" ? local(node) : [];
    });
  });
}
