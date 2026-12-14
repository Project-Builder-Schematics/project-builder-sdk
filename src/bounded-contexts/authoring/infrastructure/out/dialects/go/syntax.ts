import type { Node } from "web-tree-sitter";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";


export function lineEnding(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

export function splice(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

/** The whitespace that starts the line holding `index`. */
export function indentAt(text: string, index: number): string {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
}

export function lineStartOf(text: string, index: number): number {
  return text.lastIndexOf("\n", index - 1) + 1;
}

/** The index of the line break that ends the line holding `index`, before its `\r`. */
export function lineEndOf(text: string, index: number): number {
  const newline = text.indexOf("\n", index);
  if (newline === -1) return text.length;
  return text[newline - 1] === "\r" ? newline - 1 : newline;
}

export function width(text: string): number {
  return [...text].length;
}

/** Orders strings by their UTF-8 bytes, as Go's `sort.Strings` does. */
export function compareBytes(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

export function topLevel(root: Node, type: string): Node[] {
  return root.namedChildren.filter((child) => child.type === type);
}

/** The type name of a receiver, without `*`, type parameters or parentheses. */
export function receiverBase(method: Node): string {
  let type = method.childForFieldName("receiver")?.namedChildren.find((child) => child.type === "parameter_declaration")?.childForFieldName("type") ?? null;
  while (type !== null) {
    if (type.type === "pointer_type" || type.type === "parenthesized_type") type = type.namedChildren[0] ?? null;
    else if (type.type === "generic_type") type = type.childForFieldName("type");
    else break;
  }
  return type?.text ?? "";
}

/** An empty file has no package clause, so no op can write into it. */
export function assertNotEmpty(op: string, doc: { text: string }): void {
  if (doc.text === "") throw dialectError(`${op} — the file is empty and has no package clause`);
}
