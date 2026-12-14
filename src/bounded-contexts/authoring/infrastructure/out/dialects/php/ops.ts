import type { Node } from "web-tree-sitter";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import { withTree, type PhpDocument } from "./ast.ts";
import { compileChecksHold } from "./checks.ts";
import {
  BUILT_IN_TYPES,
  assertBoolean,
  assertIdentifier,
  assertNamespace,
  assertOptions,
  assertQualifiedName,
  assertType,
  className,
  compact,
  isReserved,
  refuse,
} from "./names.ts";
import { usesOf } from "./queries.ts";
import { endOfNode, findType, indentAt, indentCode, indentUnit, lineEnding, splice, statements } from "./syntax.ts";

export interface UseOptions {
  /** Writes `use function name;`. */
  function?: boolean;
  /** Writes `use const name;`. */
  const?: boolean;
  /** Writes `use name as alias;`. */
  alias?: string;
}

export interface FromOptions {
  /** The namespace that declares the type; its `use` is added unless the file already sees the type. */
  from?: string;
}

export interface ConstructorParameterOptions extends FromOptions {
  /** The visibility of the promoted property, `private` when absent. */
  visibility?: "public" | "protected" | "private";
  /** Writes `readonly`; `true` when absent. */
  readonly?: boolean;
}

type Kind = "class" | "function" | "const";

// PHP resolves class and function names ignoring case, constant names exactly.
const sameName = (kind: Kind, a: string, b: string): boolean => (kind === "const" ? a === b : a.toLowerCase() === b.toLowerCase());
const lastPart = (name: string): string => name.split("\\").at(-1)!;

/** A blank line separates the new statement from what follows, unless one already does or nothing follows. */
function blankAfter(text: string, at: number, eol: string): string {
  const rest = text.slice(at);
  return rest.trim() === "" || /^[ \t]*\r?\n[ \t]*\r?\n/.test(rest) ? "" : eol;
}

/** The text with `use name;` added by the placement rules of A-194, or `undefined` when the file already imports it. */
function withUse(op: string, text: string, name: string, kind: Kind, alias: string | undefined): string | undefined {
  return withTree(text, (root) => {
    const label = `${op}(${JSON.stringify(name)})`;
    const namespaces = root.namedChildren.filter((child) => child.type === "namespace_definition");
    if (namespaces.length > 1) {
      throw dialectError(`${label} — the file declares ${namespaces.length} namespaces, so the op cannot tell which one imports the name; edit it with .modify()`);
    }
    const uses = statements(root).filter((statement) => statement.node.type === "namespace_use_declaration");
    const imported = uses.flatMap((statement) => usesOf(statement.node)).filter((entry) => entry.kind === kind);
    if (imported.some((entry) => sameName(kind, entry.name, name) && entry.alias === alias)) return undefined;
    const short = alias ?? lastPart(name);
    const clash = imported.find((entry) => sameName(kind, entry.alias ?? lastPart(entry.name), short));
    if (clash !== undefined) {
      throw dialectError(`${label} — the short name \`${short}\` already imports ${JSON.stringify(clash.name)}, and PHP refuses a second import of it`);
    }
    const eol = lineEnding(text);
    const line = `use ${kind === "class" ? "" : `${kind} `}${name}${alias === undefined ? "" : ` as ${alias}`};`;
    const last = uses.at(-1)?.node;
    if (last !== undefined) {
      const at = endOfNode(text, last);
      return splice(text, at, at, eol + indentAt(text, last.startIndex) + line);
    }
    const namespace = namespaces[0];
    const body = namespace?.childForFieldName("body") ?? null;
    if (namespace !== undefined && body !== null) {
      const open = body.children[0]!;
      const first = body.namedChildren.find((child) => child.type !== "comment");
      const inner =
        first !== undefined && first.startPosition.row > open.startPosition.row
          ? indentAt(text, first.startIndex)
          : indentAt(text, namespace.startIndex) + indentUnit(text, root);
      return splice(text, open.endIndex, open.endIndex, eol + inner + line + (first === undefined ? "" : eol));
    }
    const anchor =
      namespace ??
      root.namedChildren.filter((child) => child.type === "declare_statement").at(-1) ??
      root.namedChildren.find((child) => child.type === "php_tag");
    if (anchor === undefined) throw dialectError(`${label} — the file has no \`<?php\` tag, so it holds no PHP code`);
    const at = endOfNode(text, anchor);
    return splice(text, at, at, eol + eol + line + blankAfter(text, at, eol));
  });
}

/**
 * Adds `use from\type;` unless `from` is absent, `from` is the namespace that declares the edited
 * type, or the file already imports that name (A-195).
 */
function importFrom(op: string, text: string, typeName: string, type: string, from: string | undefined): string {
  if (from === undefined) return text;
  const name = `${from}\\${type}`;
  const seen = withTree(text, (root) => {
    if (sameName("class", findType(root, op, typeName).namespace, from)) return true;
    const imported = statements(root)
      .filter((statement) => statement.node.type === "namespace_use_declaration")
      .flatMap((statement) => usesOf(statement.node));
    return imported.some((entry) => entry.kind === "class" && sameName("class", entry.name, name) && sameName("class", entry.alias ?? type, type));
  });
  return seen ? text : (withUse(op, text, name, "class", undefined) ?? text);
}

/** Checks `from` and, when it is given, that `type` names one class, unqualified. */
function fromOption(op: string, from: unknown, argument: string, type: string): string | undefined {
  if (from === undefined) return undefined;
  assertNamespace(op, "from", from);
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(type) || BUILT_IN_TYPES.has(type.toLowerCase()) || isReserved(type)) {
    refuse(op, argument, type, "not one unqualified class name, which `from` needs");
  }
  return from;
}

/** Applies `edit` to the one type named `typeName` and imports `type` from `from`; an edit that returns `undefined` leaves the file as it is. */
function editType(
  doc: PhpDocument,
  op: string,
  typeName: string,
  imported: { type: string; from: string | undefined },
  edit: (text: string, root: Node, type: Node) => string | undefined
): void {
  const edited = withTree(doc.text, (root) => edit(doc.text, root, findType(root, op, typeName).node));
  if (edited !== undefined) doc.text = importFrom(op, edited, typeName, imported.type, imported.from);
}

const label = (op: string, typeName: string): string => `${op}(${JSON.stringify(typeName)})`;
const kindOf = (type: Node): string => type.type.replace("_declaration", "");
const article = (kind: string): string => `${/^[aeiou]/.test(kind) ? "an" : "a"} ${kind}`;
const named = (node: Node | undefined): Node[] => (node?.namedChildren ?? []).filter((child) => child.type !== "comment");

export function addUse(doc: PhpDocument, name: string, options?: UseOptions): void {
  const op = "addUse";
  assertQualifiedName(op, "name", name);
  const opts = assertOptions(op, options, ["function", "const", "alias"]) as UseOptions;
  assertBoolean(op, "function", opts.function);
  assertBoolean(op, "const", opts.const);
  if (opts.function === true && opts.const === true) throw dialectError(`${op} — \`options\` must not set both \`function\` and \`const\``);
  if (opts.alias !== undefined && (typeof opts.alias !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(opts.alias) || isReserved(opts.alias))) {
    throw dialectError(`${op} — \`options\` must hold an \`alias\` that is a PHP name and not a reserved word`);
  }
  const kind: Kind = opts.function === true ? "function" : opts.const === true ? "const" : "class";
  const edited = withUse(op, doc.text, name.replace(/^\\/, ""), kind, opts.alias);
  if (edited !== undefined) doc.text = edited;
}

export function addBaseType(doc: PhpDocument, typeName: string, base: string, options?: FromOptions): void {
  const op = "addBaseType";
  assertIdentifier(op, "typeName", typeName);
  assertQualifiedName(op, "base", base);
  const from = fromOption(op, assertOptions(op, options, ["from"]).from, "base", base);
  editType(doc, op, typeName, { type: base, from }, (text, _root, type) => {
    const kind = kindOf(type);
    if (kind !== "class" && kind !== "interface") throw dialectError(`${label(op, typeName)} — ${article(kind)} has no parent`);
    const parents = type.namedChildren.find((child) => child.type === "base_clause");
    const name = type.childForFieldName("name")!;
    if (parents === undefined) return splice(text, name.endIndex, name.endIndex, ` extends ${base}`);
    const listed = named(parents);
    if (listed.some((parent) => className(parent.text) === className(base))) return undefined;
    if (kind === "class") {
      throw dialectError(`${label(op, typeName)} — \`${typeName}\` already extends \`${listed[0]!.text}\`, and a PHP class has one parent`);
    }
    return splice(text, parents.endIndex, parents.endIndex, `, ${base}`);
  });
}

export function addInterface(doc: PhpDocument, typeName: string, iface: string, options?: FromOptions): void {
  const op = "addInterface";
  assertIdentifier(op, "typeName", typeName);
  assertQualifiedName(op, "interface", iface);
  const from = fromOption(op, assertOptions(op, options, ["from"]).from, "interface", iface);
  editType(doc, op, typeName, { type: iface, from }, (text, _root, type) => {
    const kind = kindOf(type);
    if (kind !== "class" && kind !== "enum") {
      const hint = kind === "interface" ? "; an interface takes its parents with addBaseType" : "";
      throw dialectError(`${label(op, typeName)} — ${article(kind)} implements no interface${hint}`);
    }
    const list = type.namedChildren.find((child) => child.type === "class_interface_clause");
    if (list !== undefined) {
      if (named(list).some((entry) => className(entry.text) === className(iface))) return undefined;
      return splice(text, list.endIndex, list.endIndex, `, ${iface}`);
    }
    // The header ends with the parent of a class or the backing type of an enum, else with the name.
    const body = type.childForFieldName("body")!;
    const header = type.children.slice(0, type.children.findIndex((child) => child.id === body.id)).filter((child) => child.type !== "comment");
    const at = header.at(-1)!.endIndex;
    return splice(text, at, at, ` implements ${iface}`);
  });
}

const MEMBER_DECLARATIONS: ReadonlySet<string> = new Set(["const_declaration", "property_declaration", "method_declaration", "use_declaration", "enum_case"]);

function assertMember(op: string, source: unknown): asserts source is string {
  if (typeof source !== "string") throw dialectError(`${op} — \`source\` must be a string`);
  // An enum case parses only inside an enum, so the member is tried in a class and in an enum.
  const single = ["class", "enum"].some((holder) =>
    withTree(`<?php ${holder} C {\n${source}\n}`, (root) => {
      // A source that closes the wrapper's brace would add declarations beside it.
      if (root.hasError || !compileChecksHold(root) || root.namedChildren.filter((child) => child.type !== "php_tag").length !== 1) return false;
      const members = named(root.descendantsOfType(["declaration_list", "enum_declaration_list"])[0] ?? undefined);
      return members.length === 1 && MEMBER_DECLARATIONS.has(members[0]!.type);
    })
  );
  if (!single) {
    throw dialectError(`${op} — \`source\` must be exactly one member declaration (a constant, a property, a method, a trait \`use\` or an enum case)`);
  }
}

/** The text with `source` appended to the body of `type` by the layout rules of A-192 and A-198. */
function appendMember(text: string, root: Node, type: Node, source: string): string {
  const eol = lineEnding(text);
  const declIndent = indentAt(text, type.startIndex);
  const unit = indentUnit(text, root);
  const body = type.childForFieldName("body")!;
  const children = body.namedChildren;
  const members = named(body);
  const open = body.children[0]!;
  const close = body.children.at(-1)!;
  if (open.startPosition.row === close.startPosition.row) {
    const lines = [...children.map((child) => child.text), source].map((code) => indentCode(code, declIndent + unit, eol));
    return splice(text, open.endIndex, close.startIndex, eol + lines.join(eol) + eol + declIndent);
  }
  if (children.length === 0) return splice(text, open.endIndex, open.endIndex, eol + indentCode(source, declIndent + unit, eol));
  const at = endOfNode(text, children.at(-1)!);
  const memberIndent = members.length > 0 ? indentAt(text, members.at(-1)!.startIndex) : declIndent + unit;
  const blank =
    members.length >= 2
      ? /\n[ \t]*\r?\n/.test(text.slice(members.at(-2)!.endIndex, members.at(-1)!.startIndex))
      : members.length === 1 && source.trim().includes("\n");
  return splice(text, at, at, eol + (blank ? eol : "") + indentCode(source, memberIndent, eol));
}

export function addMember(doc: PhpDocument, typeName: string, source: string): void {
  const op = "addMember";
  assertIdentifier(op, "typeName", typeName);
  assertMember(op, source);
  editType(doc, op, typeName, { type: "", from: undefined }, (text, root, type) => {
    if (named(type.childForFieldName("body") ?? undefined).some((member) => compact(member.text) === compact(source))) return undefined;
    return appendMember(text, root, type, source);
  });
}

const VISIBILITIES = ["public", "protected", "private"];

export function addConstructorParameter(doc: PhpDocument, typeName: string, name: string, type: string, options?: ConstructorParameterOptions): void {
  const op = "addConstructorParameter";
  assertIdentifier(op, "typeName", typeName);
  assertIdentifier(op, "name", name);
  if (name === "this") refuse(op, "name", name, "`this`, which PHP reserves for the current object");
  assertType(op, "type", type);
  const opts = assertOptions(op, options, ["from", "visibility", "readonly"]) as ConstructorParameterOptions;
  if (opts.visibility !== undefined && !VISIBILITIES.includes(opts.visibility)) {
    throw dialectError(`${op} — \`visibility\` must be "public", "protected" or "private"`);
  }
  assertBoolean(op, "readonly", opts.readonly);
  const written = type.trim();
  const from = fromOption(op, opts.from, "type", written);
  const parameter = `${opts.visibility ?? "private"} ${opts.readonly === false ? "" : "readonly "}${written} $${name}`;
  editType(doc, op, typeName, { type: written, from }, (text, root, target) => {
    const kind = kindOf(target);
    if (kind !== "class") throw dialectError(`${label(op, typeName)} — only a class is edited; edit ${article(kind)} with .modify()`);
    const body = target.childForFieldName("body")!;
    const methods = named(body).filter((member) => member.type === "method_declaration");
    const constructor = methods.find((method) => method.childForFieldName("name")?.text.toLowerCase() === "__construct");
    if (constructor === undefined) {
      const source = `public function __construct(${parameter})\n{\n}`;
      let anchor = methods[0];
      if (anchor === undefined) return appendMember(text, root, target, source);
      // A doc comment right above the first method stays with it.
      while (anchor.previousNamedSibling?.type === "comment" && anchor.previousNamedSibling.endPosition.row === anchor.startPosition.row - 1) {
        anchor = anchor.previousNamedSibling;
      }
      const eol = lineEnding(text);
      const lineStart = text.lastIndexOf("\n", anchor.startIndex - 1) + 1;
      // A method that shares its line with other code, such as the class's `{`, gets a one-line constructor before it.
      if (text.slice(lineStart, anchor.startIndex).trim() !== "") {
        return splice(text, anchor.startIndex, anchor.startIndex, `public function __construct(${parameter}) {} `);
      }
      return splice(text, lineStart, lineStart, indentCode(source, indentAt(text, anchor.startIndex), eol) + eol + eol);
    }
    const list = constructor.childForFieldName("parameters")!;
    const params = named(list);
    const same = params.find((param) => param.childForFieldName("name")?.text === `$${name}`);
    if (same !== undefined) {
      if (compact(same.text) === compact(parameter)) return undefined;
      throw dialectError(`${label(op, typeName)} — the constructor already declares \`$${name}\` as \`${same.text}\``);
    }
    const last = params.at(-1);
    if (last === undefined) return splice(text, list.startIndex + 1, list.startIndex + 1, parameter);
    if (last.type === "variadic_parameter") {
      throw dialectError(`${label(op, typeName)} — the constructor ends with the variadic parameter \`${last.text}\`, and nothing may follow it`);
    }
    if (last.startPosition.row === list.startPosition.row) return splice(text, last.endIndex, last.endIndex, `, ${parameter}`);
    const eol = lineEnding(text);
    const indent = indentAt(text, last.startIndex);
    const comma = list.children.find((child) => child.type === "," && child.startIndex >= last.endIndex);
    if (comma !== undefined) return splice(text, comma.endIndex, comma.endIndex, `${eol}${indent}${parameter},`);
    return splice(text, last.endIndex, last.endIndex, `,${eol}${indent}${parameter}`);
  });
}
