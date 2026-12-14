import type { Node } from "web-tree-sitter";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";

export const TYPE_DECLARATIONS: ReadonlySet<string> = new Set([
  "class_declaration",
  "interface_declaration",
  "trait_declaration",
  "enum_declaration",
]);

/** A statement at the top level of the file or of a namespace, with the namespace whose code it belongs to. */
export type Statement = { node: Node; namespace: string };

/**
 * Every statement at the top level or in a namespace. A `namespace X;` statement owns the
 * statements after it up to the next one; a block namespace owns its body.
 */
export function statements(root: Node): Statement[] {
  const found: Statement[] = [];
  let current = "";
  for (const child of root.namedChildren) {
    if (child.type !== "namespace_definition") {
      found.push({ node: child, namespace: current });
      continue;
    }
    const name = child.childForFieldName("name")?.text.replace(/\s+/g, "") ?? "";
    const body = child.childForFieldName("body");
    if (body === null) current = name;
    else for (const statement of body.namedChildren) found.push({ node: statement, namespace: name });
  }
  return found;
}

/** The classes, interfaces, traits and enums at the top level or in a namespace; one inside a function or a condition is not a target. */
export function topLevelTypes(root: Node): Statement[] {
  return statements(root).filter((statement) => TYPE_DECLARATIONS.has(statement.node.type));
}

/** The one class, interface, trait or enum named `typeName`, compared ignoring case; none or several reject. */
export function findType(root: Node, op: string, typeName: string): Statement {
  const wanted = typeName.toLowerCase();
  const matches = topLevelTypes(root).filter((type) => type.node.childForFieldName("name")?.text.toLowerCase() === wanted);
  if (matches.length === 1) return matches[0]!;
  const why =
    matches.length === 0
      ? `no class, interface, trait or enum named \`${typeName}\` is declared at the top level or in a namespace`
      : `\`${typeName}\` names ${matches.length} declarations; edit them with .modify()`;
  throw dialectError(`${op}(${JSON.stringify(typeName)}) — ${why}`);
}

const BODIES = ["declaration_list", "enum_declaration_list"];

export function lineEnding(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

/** The whitespace that starts the line holding `index`. */
export function indentAt(text: string, index: number): string {
  const lineStart = text.lastIndexOf("\n", index - 1) + 1;
  return /^[ \t]*/.exec(text.slice(lineStart))![0];
}

/**
 * The indentation unit the file uses for members: the step from the first type holding a member
 * on its own line to that member, four spaces when the file has none.
 */
export function indentUnit(text: string, root: Node): string {
  for (const body of root.descendantsOfType(BODIES)) {
    const member = body!.namedChildren.find((child) => child.type !== "comment");
    if (member === undefined || member.startPosition.row === body!.startPosition.row) continue;
    const outer = indentAt(text, body!.parent!.startIndex);
    const inner = indentAt(text, member.startIndex);
    if (inner.startsWith(outer) && inner.length > outer.length) return inner.slice(outer.length);
  }
  return "    ";
}

/** Writes `code` at `indent`: each line after the first keeps its indentation relative to the first. */
export function indentCode(code: string, indent: string, eol: string): string {
  const lines = code.trim().split(/\r?\n/);
  const base = /^[ \t]*/.exec(code.split(/\r?\n/).find((line) => line.trim() !== "") ?? "")![0];
  return lines
    .map((line, index) => {
      if (index === 0) return indent + line;
      if (line.trim() === "") return "";
      return indent + (line.startsWith(base) ? line.slice(base.length) : line.trimStart());
    })
    .join(eol);
}

/** Where code inserted after `node` goes: past a comment that ends the node's line, so that comment stays with it. */
export function endOfNode(text: string, node: Node): number {
  const end = node.endIndex;
  const newline = text.indexOf("\n", end);
  const rest = text.slice(end, newline === -1 ? text.length : newline).replace(/\r$/, "");
  return /^\s*(\/\/.*|#(?!\[).*|\/\*.*\*\/\s*)$/.test(rest) ? end + rest.length : end;
}

export function splice(text: string, start: number, end: number, insert: string): string {
  return text.slice(0, start) + insert + text.slice(end);
}

/** `$name` without its `$`. */
export function variableName(node: Node): string {
  return node.text.replace(/^\$/, "");
}
