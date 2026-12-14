import type { Node } from "web-tree-sitter";
import { withTree, type GoDocument } from "./ast.ts";

export type ReadValue = { text: string; constant: boolean; value?: string | number };
export type CallEntry = { callee: string; line: number; column: number; args: ReadValue[] };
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

type Reader = (node: Node) => ReadValue;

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

  return (node) => {
    const value = literalValue(resolve(node));
    return { text: node.text, constant: isConstant(node, new Set()), ...(value !== undefined && { value }) };
  };
}

/** Every call and every conversion written like one whose callee is written as `callee`, or every one when omitted (A-213). */
export function calls(ast: GoDocument, callee?: string): CallEntry[] {
  return withTree(ast.text, (root) => {
    const read = reader(root);
    return root.descendantsOfType(["call_expression", "type_conversion_expression"]).flatMap((node) => {
      const isCall = node!.type === "call_expression";
      const found = node!.childForFieldName(isCall ? "function" : "type")!.text;
      if (callee !== undefined && found !== callee) return [];
      const args = isCall ? (node!.childForFieldName("arguments")?.namedChildren ?? []) : [node!.childForFieldName("operand")!];
      return [{ callee: found, ...placeOf(node!), args: args.filter((arg) => arg.type !== "comment").map(read) }];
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
