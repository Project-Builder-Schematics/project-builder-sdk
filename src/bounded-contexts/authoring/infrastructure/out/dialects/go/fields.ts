import type { Node } from "web-tree-sitter";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import { withTree, type GoDocument } from "./ast.ts";
import { assertIdentifier, assertOptions, assertType, compact } from "./names.ts";
import { assertNotEmpty, indentAt, lineEndOf, lineEnding, splice, topLevel, width } from "./syntax.ts";

export interface FieldOptions {
  /** The struct tag, written between backquotes. */
  tag?: string;
}

interface Entry {
  field: Node;
  comment: Node | undefined;
  /** The cells gofmt aligns, or `undefined` when the field is not a line this op can rewrite. */
  cells: string[] | undefined;
}

const collapse = (text: string) => text.replace(/\s+/g, " ").trim();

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

function tagValue(tag: Node): string {
  if (tag.type === "raw_string_literal") return tag.text.slice(1, -1);
  try {
    return JSON.parse(tag.text) as string;
  } catch {
    return tag.text.slice(1, -1);
  }
}

/** The cells of a single-line field as go/printer lays them out: names, type, tag, trailing comment. */
function cellsOf(text: string, field: Node, comment: Node | undefined): string[] | undefined {
  if (field.startPosition.row !== field.endPosition.row) return undefined;
  const type = field.childForFieldName("type")!;
  const tag = field.childForFieldName("tag")?.text;
  const names = field.childrenForFieldName("name").filter((name) => name.isNamed);
  const cells =
    names.length > 0
      ? [text.slice(names[0]!.startIndex, names.at(-1)!.endIndex), type.text, tag, comment?.text]
      : [text.slice(field.startIndex, type.endIndex), tag ?? (comment === undefined ? undefined : ""), comment?.text];
  const written = cells.filter((cell): cell is string => cell !== undefined);
  const end = comment?.endIndex ?? field.endIndex;
  return collapse(text.slice(field.startIndex, end)) === collapse(written.join(" ")) ? written : undefined;
}

function entriesOf(text: string, list: Node): Entry[] {
  const children = list.namedChildren;
  return children.flatMap((field, index): Entry[] => {
    if (field.type !== "field_declaration") return [];
    const next = children[index + 1];
    const comment = next?.type === "comment" && next.startPosition.row === field.endPosition.row ? next : undefined;
    return [{ field, comment, cells: cellsOf(text, field, comment) }];
  });
}

/** Pads every cell that another cell follows the way tabwriter does: one column block per run of consecutive lines holding that cell. */
export function align(lines: string[][]): string[] {
  const padTo = lines.map((cells) => cells.map(() => 0));
  const columns = Math.max(...lines.map((cells) => cells.length));
  for (let column = 0; column < columns - 1; column++) {
    for (let from = 0; from < lines.length; ) {
      if (lines[from]!.length <= column + 1) {
        from++;
        continue;
      }
      let to = from;
      while (to < lines.length && lines[to]!.length > column + 1) to++;
      const widest = Math.max(...lines.slice(from, to).map((cells) => width(cells[column]!)));
      for (let i = from; i < to; i++) padTo[i]![column] = widest === 0 ? 0 : widest + 1;
      from = to;
    }
  }
  return lines.map((cells, i) => cells.map((cell, k) => (k < cells.length - 1 ? cell + " ".repeat(padTo[i]![k]! - width(cell)) : cell)).join(""));
}

function findStruct(root: Node, op: string, typeName: string): { spec: Node; list: Node | undefined } {
  const specs = topLevel(root, "type_declaration")
    .flatMap((declaration) => declaration.namedChildren.filter((child) => child.type === "type_spec" || child.type === "type_alias"))
    .filter((spec) => spec.childForFieldName("name")?.text === typeName);
  const label = `${op}(${JSON.stringify(typeName)})`;
  if (specs.length !== 1) {
    const why = specs.length === 0 ? `no type named \`${typeName}\` is declared at the top level` : `\`${typeName}\` is declared ${specs.length} times`;
    throw dialectError(`${label} — ${why}`);
  }
  const spec = specs[0]!;
  const struct = spec.type === "type_spec" ? spec.childForFieldName("type") : null;
  if (struct?.type !== "struct_type") throw dialectError(`${label} — \`${typeName}\` is not a struct type`);
  return { spec, list: struct.namedChildren.find((child) => child.type === "field_declaration_list") };
}

export function addStructField(doc: GoDocument, typeName: string, name: string, type: string, options?: FieldOptions): void {
  const op = "addStructField";
  assertIdentifier(op, "typeName", typeName);
  assertIdentifier(op, "name", name);
  assertType(op, "type", type);
  const { tag } = assertOptions(op, options, ["tag"]);
  if (tag !== undefined) {
    if (typeof tag !== "string") throw dialectError(`${op} — \`options\` must hold a \`tag\` that is a string`);
    if (/[`\r\n]/.test(tag)) throw dialectError(`${op} — \`options\` must hold a \`tag\` without a backquote or a line break`);
  }
  assertNotEmpty(op, doc);
  const edited = withTree(doc.text, (root) => insertField(doc.text, root, typeName, name, type.trim(), tag as string | undefined));
  if (edited !== undefined) doc.text = edited;
}

function insertField(text: string, root: Node, typeName: string, name: string, type: string, tag: string | undefined): string | undefined {
  const op = "addStructField";
  const label = `${op}(${JSON.stringify(typeName)})`;
  const { spec, list } = findStruct(root, op, typeName);
  const entries = list === undefined ? [] : entriesOf(text, list);
  const wantedTag = tag === undefined ? undefined : `\`${tag}\``;
  for (const { field } of entries) {
    const fieldType = field.childForFieldName("type")!;
    const fieldTag = field.childForFieldName("tag");
    const names = field.childrenForFieldName("name").filter((child) => child.isNamed);
    if (names.length === 0) {
      if (embeddedName(fieldType) === name) throw dialectError(`${label} — an embedded field \`${name}\` is already declared`);
      continue;
    }
    if (!names.some((child) => child.text === name)) continue;
    const sameTag = fieldTag === null ? tag === undefined : tag !== undefined && compact(tagValue(fieldTag)) === compact(tag);
    if (compact(fieldType.text) === compact(type) && sameTag) return undefined;
    throw dialectError(`${label} — a field \`${name}\` of type \`${fieldType.text}\`${fieldTag === null ? "" : ` with tag ${fieldTag.text}`} is already declared`);
  }

  const typeLines = type.split(/\r?\n/);
  const multiline = typeLines.length > 1;
  const newCells = multiline ? [name, typeLines[0]!] : [name, type, ...(wantedTag === undefined ? [] : [wantedTag])];
  const eol = lineEnding(text);
  const unit = "\t";
  const declIndent = indentAt(text, spec.startIndex);
  const rest = (indent: string) =>
    typeLines
      .slice(1)
      .map((line, index, all) => (line === "" ? "" : indent + line) + (index === all.length - 1 && wantedTag !== undefined ? ` ${wantedTag}` : ""))
      .join(eol);
  const written = (indent: string, aligned: string) => indent + aligned + (multiline ? eol + rest(indent) : "");

  if (list === undefined || list.startPosition.row === list.endPosition.row) {
    const body = list === undefined ? [] : list.namedChildren;
    if (body.some((child) => child.type === "comment")) {
      throw dialectError(`${label} — the struct is written on one line with a comment; edit it with .modify()`);
    }
    const inner = declIndent + unit;
    const existing = entries.map((entry) => entry.cells);
    if (existing.some((cells) => cells === undefined)) throw dialectError(`${label} — a field of the one-line struct is not one this op can rewrite; edit it with .modify()`);
    const lines = align([...(existing as string[][]), newCells]);
    const fields = lines.map((line, index) => (index === lines.length - 1 ? written(inner, line) : inner + line));
    return splice(text, list!.startIndex, list!.endIndex, `${text[list!.startIndex - 1] === " " ? "" : " "}{${eol}${fields.join(eol)}${eol}${declIndent}}`);
  }

  const last = entries.at(-1);
  if (last === undefined) {
    const anchor = list.namedChildren.at(-1) ?? list.children[0]!;
    const indent = list.namedChildren.length > 0 ? indentAt(text, anchor.startIndex) : declIndent + unit;
    const at = lineEndOf(text, anchor.endIndex);
    return splice(text, at, at, eol + written(indent, newCells.join(" ")));
  }

  const run: Entry[] = [];
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]!;
    if (entry.cells === undefined) break;
    if (run.length > 0 && run[0]!.field.startPosition.row !== entry.field.endPosition.row + 1) break;
    run.unshift(entry);
  }
  const indent = indentAt(text, last.field.startIndex);
  const lines = align([...run.map((entry) => entry.cells!), newCells]);
  let result = text;
  const at = lineEndOf(text, last.field.endIndex);
  result = splice(result, at, at, eol + written(indent, lines.at(-1)!));
  for (let i = run.length - 1; i >= 0; i--) {
    const { field, comment } = run[i]!;
    const end = comment?.endIndex ?? field.endIndex;
    if (text.slice(field.startIndex, end) !== lines[i]) result = splice(result, field.startIndex, end, lines[i]!);
  }
  return result;
}
