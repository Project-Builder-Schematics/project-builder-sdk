import type { Node } from "web-tree-sitter";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import { isValidGo, withTree, type GoDocument } from "./ast.ts";
import { assertIdentifier, assertImportPath, assertOptions, assertString, compact, isIdentifier } from "./names.ts";
import { assertNotEmpty, compareBytes, lineEndOf, lineEnding, lineStartOf, receiverBase, splice, topLevel } from "./syntax.ts";

export { addStructField, type FieldOptions } from "./fields.ts";
export { addStatement, type StatementOptions, type StatementPosition } from "./statements.ts";

export interface ImportOptions {
  /** The name the import is written under: an alias, `_` or `.`. */
  name?: string;
}

interface Spec {
  node: Node;
  path: string;
  name: string | undefined;
}

interface Item {
  node: Node;
  spec: Spec | undefined;
}

function specOf(node: Node): Spec {
  const literal = node.childForFieldName("path")!;
  return { node, path: literal.text.slice(1, -1), name: node.childForFieldName("name")?.text };
}

const isStd = (path: string) => !path.split("/")[0]!.includes(".");
const importDeclarations = (root: Node) => topLevel(root, "import_declaration");
const listOf = (declaration: Node) => declaration.namedChildren.find((child) => child.type === "import_spec_list");

/** The imports of a parenthesized declaration, split into the runs between blank lines. */
function groupsOf(list: Node): Item[][] {
  const groups: Item[][] = [];
  let previous: Node | undefined;
  for (const node of list.namedChildren) {
    const item: Item = { node, spec: node.type === "import_spec" ? specOf(node) : undefined };
    if (previous === undefined || node.startPosition.row - previous.endPosition.row >= 2) groups.push([]);
    groups.at(-1)!.push(item);
    previous = node;
  }
  return groups;
}

const importLine = (path: string, name: string | undefined) => `${name === undefined ? "" : `${name} `}"${path}"`;

/** The first item of the comment lines that sit directly above `index`, so a comment stays with its import. */
function leadOf(group: Item[], index: number): Node {
  let lead = index;
  const ownLine = (i: number) => group[i]!.node.type === "comment" && (i === 0 || group[i - 1]!.node.endPosition.row < group[i]!.node.startPosition.row);
  while (lead > 0 && ownLine(lead - 1) && group[lead - 1]!.node.endPosition.row + 1 === group[lead]!.node.startPosition.row) lead--;
  return group[lead]!.node;
}

function insertIntoList(text: string, list: Node, path: string, name: string | undefined): string {
  const eol = lineEnding(text);
  const line = importLine(path, name);
  const groups = groupsOf(list);
  const std = isStd(path);
  if (groups.length === 0) {
    const [open, close] = [list.children[0]!, list.children.at(-1)!];
    return splice(text, open.endIndex, close.startIndex, `${eol}\t${line}${eol}`);
  }
  const group = groups.find((items) => items.some((item) => item.spec !== undefined && isStd(item.spec.path) === std));
  if (group === undefined) {
    if (std) {
      const first = groups[0]![0]!.node;
      const at = lineStartOf(text, first.startIndex);
      return splice(text, at, at, `${/^[ \t]*/.exec(text.slice(at))![0]}${line}${eol}${eol}`);
    }
    const last = groups.at(-1)!.at(-1)!.node;
    const at = lineEndOf(text, last.endIndex);
    return splice(text, at, at, `${eol}${eol}${/^[ \t]*/.exec(text.slice(lineStartOf(text, last.startIndex)))![0]}${line}`);
  }
  const after = group.findIndex(
    (item) => item.spec !== undefined && (compareBytes(item.spec.path, path) || compareBytes(item.spec.name ?? "", name ?? "")) > 0
  );
  const indent = /^[ \t]*/.exec(text.slice(lineStartOf(text, group.find((item) => item.spec)!.node.startIndex)))![0];
  if (after !== -1) {
    const at = lineStartOf(text, leadOf(group, after).startIndex);
    return splice(text, at, at, `${indent}${line}${eol}`);
  }
  const at = lineEndOf(text, group.at(-1)!.node.endIndex);
  return splice(text, at, at, `${eol}${indent}${line}`);
}

/** The text with a blank line kept between the new code at `at` and what follows it. */
function newDeclaration(text: string, at: number, code: string): string {
  const eol = lineEnding(text);
  const rest = text.slice(at);
  const blankFollows = /^(\r?\n)?$/.test(rest) || /^\r?\n[ \t]*\r?\n/.test(rest);
  return splice(text, at, at, `${eol}${eol}${code}${blankFollows ? "" : eol}`);
}

function withImport(text: string, path: string, name: string | undefined): string | undefined {
  return withTree(text, (root) => {
    const declarations = importDeclarations(root);
    const specs = declarations.flatMap((declaration) => {
      const list = listOf(declaration);
      return (list === undefined ? declaration.namedChildren : list.namedChildren).filter((child) => child.type === "import_spec").map(specOf);
    });
    const label = `addImport(${JSON.stringify(path)})`;
    if (specs.some((spec) => spec.path === path && spec.name === name)) return undefined;
    const renamed = specs.find((spec) => spec.path === path);
    if (renamed !== undefined) {
      throw dialectError(`${label} — the file already imports ${JSON.stringify(path)}${renamed.name === undefined ? " without a name" : ` as \`${renamed.name}\``}`);
    }
    const taken = name === undefined || name === "_" || name === "." ? undefined : specs.find((spec) => spec.name === name);
    if (taken !== undefined) throw dialectError(`${label} — the name \`${name}\` already names ${JSON.stringify(taken.path)}`);

    const parenthesized = declarations.find((declaration) => listOf(declaration) !== undefined);
    if (parenthesized !== undefined) return insertIntoList(text, listOf(parenthesized)!, path, name);

    const single = declarations.find((declaration) => specOf(declaration.namedChildren.find((child) => child.type === "import_spec")!).path !== "C");
    if (single !== undefined) {
      const spec = single.namedChildren.find((child) => child.type === "import_spec")!;
      const next = single.nextNamedSibling;
      const comment = next?.type === "comment" && next.startPosition.row === single.endPosition.row ? next : undefined;
      const eol = lineEnding(text);
      const converted = splice(
        text,
        single.startIndex,
        comment?.endIndex ?? single.endIndex,
        `import (${eol}\t${spec.text}${comment === undefined ? "" : ` ${comment.text}`}${eol})`
      );
      return withTree(converted, (reparsed) => insertIntoList(converted, listOf(importDeclarations(reparsed).find((d) => listOf(d) !== undefined)!)!, path, name));
    }
    const anchor = declarations.at(-1) ?? root.namedChildren.find((child) => child.type === "package_clause")!;
    return newDeclaration(text, lineEndOf(text, anchor.endIndex), `import ${importLine(path, name)}`);
  });
}

export function addImport(doc: GoDocument, path: string, options?: ImportOptions): void {
  const op = "addImport";
  assertImportPath(op, "path", path);
  const { name } = assertOptions(op, options, ["name"]);
  if (name !== undefined) {
    if (typeof name !== "string") throw dialectError(`${op} — \`options\` must hold a \`name\` that is a string`);
    if (!isIdentifier(name) && name !== "_" && name !== ".") {
      throw dialectError(`${op} — \`options\` must hold a \`name\` that is a Go identifier, \`_\` or \`.\``);
    }
  }
  assertNotEmpty(op, doc);
  const edited = withImport(doc.text, path, name as string | undefined);
  if (edited !== undefined) doc.text = edited;
}

/** The one function or method declaration `source` holds, which may have comments around it; anything else rejects. */
function parseDeclaration(
  op: string,
  source: unknown,
  kind: "function_declaration" | "method_declaration",
  what: string
): { name: string; base: string; text: string } {
  assertString(op, "source", source);
  const code = source.trim();
  const single = withTree(`package p\n\n${code}\n`, (root) => {
    if (root.hasError) return undefined;
    const rest = root.namedChildren.filter((child) => child.type !== "package_clause" && child.type !== "comment");
    return rest.length === 1 && rest[0]!.type === kind
      ? { name: rest[0]!.childForFieldName("name")!.text, base: receiverBase(rest[0]!), text: rest[0]!.text }
      : undefined;
  });
  // The grammar alone accepts code the Go parser rejects, such as a multi-line call missing its comma.
  if (single === undefined || !isValidGo(`package p\n\n${code}\n`)) throw dialectError(`${op} — \`source\` must be exactly one ${what}`);
  return single;
}

function appendAtEnd(text: string, code: string): string {
  const tail = /(\r?\n)*$/.exec(text)![0];
  return text.slice(0, text.length - tail.length) + `${lineEnding(text)}${lineEnding(text)}${code}` + tail;
}

const inFileEol = (text: string, code: string) => code.replace(/\r?\n/g, lineEnding(text));

export function addFunction(doc: GoDocument, source: string): void {
  const op = "addFunction";
  const { name, text: declared } = parseDeclaration(op, source, "function_declaration", "function declaration without a receiver");
  assertNotEmpty(op, doc);
  const code = inFileEol(doc.text, source.trim());
  const same = withTree(doc.text, (root) => topLevel(root, "function_declaration").filter((node) => node.childForFieldName("name")!.text === name).map((node) => compact(node.text)));
  const repeatable = name === "init" || name === "_";
  if (same.includes(compact(declared))) return;
  if (same.length > 0 && !repeatable) throw dialectError(`${op}(${JSON.stringify(name)}) — the file already declares a function \`${name}\` with another text`);
  doc.text = appendAtEnd(doc.text, code);
}

export function addMethod(doc: GoDocument, typeName: string, source: string): void {
  const op = "addMethod";
  assertIdentifier(op, "typeName", typeName);
  const parsed = parseDeclaration(op, source, "method_declaration", `method declaration whose receiver type is \`${typeName}\``);
  if (parsed.base !== typeName) throw dialectError(`${op} — \`source\` must be exactly one method declaration whose receiver type is \`${typeName}\``);
  assertNotEmpty(op, doc);
  const code = inFileEol(doc.text, source.trim());
  const edited = withTree(doc.text, (root) => {
    const methods = topLevel(root, "method_declaration").filter((node) => receiverBase(node) === typeName);
    const same = methods.filter((node) => node.childForFieldName("name")!.text === parsed.name);
    if (same.some((node) => compact(node.text) === compact(parsed.text))) return undefined;
    if (same.length > 0) throw dialectError(`${op}(${JSON.stringify(typeName)}) — the file already declares a method \`${parsed.name}\` of \`${typeName}\` with another text`);
    const eol = lineEnding(doc.text);
    const anchor =
      methods.at(-1) ??
      topLevel(root, "type_declaration").find((node) => node.namedChildren.some((spec) => spec.childForFieldName("name")?.text === typeName && spec.type.startsWith("type_")));
    if (anchor === undefined) return appendAtEnd(doc.text, code);
    const at = lineEndOf(doc.text, anchor.endIndex);
    return splice(doc.text, at, at, `${eol}${eol}${code}`);
  });
  if (edited !== undefined) doc.text = edited;
}

/** The one type declaration of one type that `source` holds, which may have comments around it; anything else rejects. */
function parseType(op: string, source: unknown): { name: string; text: string } {
  assertString(op, "source", source);
  const code = source.trim();
  const single = withTree(`package p\n\n${code}\n`, (root) => {
    if (root.hasError) return undefined;
    const rest = root.namedChildren.filter((child) => child.type !== "package_clause" && child.type !== "comment");
    const declaration = rest.length === 1 && rest[0]!.type === "type_declaration" ? rest[0]! : undefined;
    const specs = declaration?.namedChildren.filter((child) => child.type === "type_spec" || child.type === "type_alias") ?? [];
    if (declaration === undefined || specs.length !== 1 || declaration.children.some((child) => child.type === "(")) return undefined;
    return { name: specs[0]!.childForFieldName("name")!.text, text: specs[0]!.text };
  });
  if (single === undefined || !isValidGo(`package p\n\n${code}\n`)) throw dialectError(`${op} — \`source\` must be exactly one type declaration of one type`);
  return single;
}

export function addType(doc: GoDocument, source: string): void {
  const op = "addType";
  const { name, text: declared } = parseType(op, source);
  assertNotEmpty(op, doc);
  const same = withTree(doc.text, (root) =>
    topLevel(root, "type_declaration")
      .flatMap((declaration) => declaration.namedChildren.filter((spec) => spec.type === "type_spec" || spec.type === "type_alias"))
      .filter((spec) => spec.childForFieldName("name")!.text === name)
      .map((spec) => compact(spec.text))
  );
  if (same.includes(compact(declared))) return;
  if (same.length > 0) throw dialectError(`${op}(${JSON.stringify(name)}) — the file already declares a type \`${name}\` with another text`);
  doc.text = appendAtEnd(doc.text, inFileEol(doc.text, source.trim()));
}
