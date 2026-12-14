import type { Node } from "web-tree-sitter";
import { withTree, type GoDocument } from "./ast.ts";

export type ReadValue = { text: string; constant: boolean; value?: string | number };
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
  args: ReadValue[];
};
export type AssignmentValue = {
  kind: "string" | "number" | "boolean" | "null" | "concatenation" | "call" | "identifier" | "other";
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
export type ImportEntry = { path: string; name?: string; line: number; column: number };
export type ParameterEntry = { name?: string; type: string };
export type FieldEntry = { name: string; type: string; tag?: string; embedded: boolean; line: number; column: number };
export type MethodSpecEntry = { name: string; parameters: ParameterEntry[]; results: ParameterEntry[]; line: number; column: number };
export type DeclarationEntry =
  | { kind: "struct"; name: string; fields: FieldEntry[]; line: number; column: number }
  | { kind: "interface"; name: string; methods: MethodSpecEntry[]; embeds: string[]; line: number; column: number }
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

  return {
    read(node) {
      const value = literalValue(resolve(node));
      return { text: node.text, constant: isConstant(node, new Set()), ...(value !== undefined && { value }) };
    },
    isConstant: (node) => isConstant(node, new Set()),
    fold: (node) => fold(node),
  };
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

/** Every call and every conversion written like one whose callee is written as `callee`, or every one when omitted (A-213). */
export function calls(ast: GoDocument, callee?: string): CallEntry[] {
  return withTree(ast.text, (root) => {
    const { read } = reader(root);
    const scope = scopeOf(root);
    return root.descendantsOfType(["call_expression", "type_conversion_expression"]).flatMap((node) => {
      const isCall = node!.type === "call_expression";
      const calleeNode = node!.childForFieldName(isCall ? "function" : "type")!;
      const found = calleeNode.text;
      if (callee !== undefined && found !== callee) return [];
      const args = isCall ? (node!.childForFieldName("arguments")?.namedChildren ?? []) : [node!.childForFieldName("operand")!];
      return [{ callee: found, ...describeCallee(calleeNode, scope), ...placeOf(node!), args: args.filter((arg) => arg.type !== "comment").map(read) }];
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

function assignmentTarget(target: Node): { kind: AssignmentEntry["kind"]; name: string } {
  if (target.type === "selector_expression") return { kind: "field", name: lastIdentifier(target) };
  if (target.type === "index_expression") {
    const decoded = stringValue(target.childForFieldName("index")!);
    if (decoded !== undefined) return { kind: "key", name: decoded };
  }
  return { kind: "variable", name: lastIdentifier(target) };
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
        const key = firstNamed(node!.namedChildren[0]!)!;
        const value = firstNamed(node!.namedChildren.at(-1)!)!;
        return [entry(key.type === "identifier" ? "field" : "key", key, stringValue(key) ?? key.text, value)];
      }
      const isSpec = node!.type === "var_spec" || node!.type === "const_spec";
      if (node!.type === "assignment_statement" && node!.childForFieldName("operator")?.text !== "=") return [];
      const targets = isSpec ? node!.childrenForFieldName("name").filter((name) => name.isNamed) : (node!.childForFieldName("left")?.namedChildren ?? []);
      const values = (isSpec ? node!.childForFieldName("value") : node!.childForFieldName("right"))?.namedChildren.filter((child) => child.type !== "comment") ?? [];
      if (values.length === 0 || (values.length !== targets.length && values.length !== 1)) return [];
      return targets.flatMap((target, index) => {
        if (target.type === "comment" || target.text === "_") return [];
        const found = isSpec ? { kind: node!.type === "const_spec" ? ("constant" as const) : ("variable" as const), name: target.text } : assignmentTarget(target);
        return [entry(found.kind, target, found.name, values[values.length === 1 ? 0 : index]!)];
      });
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

/** Every struct, interface, function and method declared at the top level (A-215). */
export function getDeclarations(ast: GoDocument): DeclarationEntry[] {
  return withTree(ast.text, (root) =>
    root.namedChildren.flatMap((node): DeclarationEntry[] => {
      if (node.type === "function_declaration" || node.type === "method_declaration") {
        const name = node.childForFieldName("name")!;
        const common = {
          name: name.text,
          parameters: parametersOf(node.childForFieldName("parameters")),
          results: parametersOf(node.childForFieldName("result")),
          ...placeOf(name),
        };
        if (node.type === "function_declaration") return [{ kind: "func", ...common }];
        return [{ kind: "method", receiver: receiverOf(node.childForFieldName("receiver")!), ...common }];
      }
      if (node.type !== "type_declaration") return [];
      return node.namedChildren.flatMap((spec): DeclarationEntry[] => {
        if (spec.type !== "type_spec") return [];
        const type = spec.childForFieldName("type")!;
        const name = spec.childForFieldName("name")!;
        if (type.type === "struct_type") return [{ kind: "struct", name: name.text, fields: fieldsOf(type), ...placeOf(name) }];
        if (type.type === "interface_type") return [{ kind: "interface", name: name.text, ...interfaceParts(type), ...placeOf(name) }];
        return [];
      });
    })
  );
}
