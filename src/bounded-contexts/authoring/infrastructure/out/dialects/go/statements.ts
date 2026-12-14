import type { Node } from "web-tree-sitter";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import { isValidGo, withTree, type GoDocument } from "./ast.ts";
import { assertOptions, assertString, compact, isIdentifier, refuse } from "./names.ts";
import { assertNotEmpty, lineEndOf, lineEnding, lineStartOf, receiverBase, splice } from "./syntax.ts";

export type StatementPosition = "start" | "end" | "beforeReturn";

export interface StatementOptions {
  /** Where the statements go in the body; `end` when omitted. `beforeReturn` needs a body that ends in a return. */
  position?: StatementPosition;
}

const POSITIONS: readonly string[] = ["start", "end", "beforeReturn"];
const CASES: ReadonlySet<string> = new Set(["expression_case", "default_case", "type_case", "communication_case"]);
const SWITCHES: ReadonlySet<string> = new Set(["expression_switch_statement", "type_switch_statement", "select_statement"]);
// Tokens whose string, or whose whole node, the layout reads as one piece.
const WHOLE: ReadonlySet<string> = new Set(["interpreted_string_literal", "raw_string_literal", "rune_literal", "comment"]);
// A line that ends in one of these continues on the next, which gofmt indents one more level.
const CONTINUES = /^(?:[-+*/%&|^<>=!.]+|:=|<-)$/;
// The source starts on this row of the text `parseSource` parses.
const FIRST_ROW = 3;

interface Target {
  type: string | undefined;
  name: string;
}

function parseTarget(op: string, value: unknown): Target {
  assertString(op, "funcOrMethod", value);
  const parts = value.split(".");
  if (parts.length > 2 || !parts.every(isIdentifier)) refuse(op, "funcOrMethod", value, "not `Name` or `Type.Name`, each a Go identifier that is not a keyword");
  return parts.length === 1 ? { type: undefined, name: parts[0]! } : { type: parts[0], name: parts[1]! };
}

function parsePosition(op: string, options: unknown): StatementPosition {
  const { position } = assertOptions(op, options, ["position"]);
  if (position === undefined) return "end";
  if (typeof position !== "string" || !POSITIONS.includes(position)) {
    throw dialectError(`${op} — \`options\` must hold a \`position\` that is "start", "end" or "beforeReturn"`);
  }
  return position as StatementPosition;
}

/** The statements and comments of a block, in order. */
const itemsOf = (body: Node) => body.namedChildren.flatMap((child) => (child.type === "statement_list" ? child.namedChildren : [child]));

/** The depth gofmt indents each source line to, or undefined for a blank line and a line inside a token that spans lines. */
function depthsOf(root: Node, count: number): (number | undefined)[] {
  const depths: (number | undefined)[] = new Array<number | undefined>(count).fill(undefined);
  // Each open bracket with the row it opened on: gofmt indents once per row, however many brackets it opens.
  const stack: { kind: string; row: number }[] = [];
  let previous: Node | undefined;
  // True while every token so far on the current line closes a bracket, as in `})`. A bracket
  // closed there takes the level of its whole row with it, so `}, b)` sits level with `call(a, func() {`.
  let leadingClosers = false;
  let closedRows = new Set<number>();
  const open = () => new Set(stack.filter((entry) => entry.kind !== "switch" && !closedRows.has(entry.row)).map((entry) => entry.row)).size;
  const visit = (node: Node): void => {
    if (!WHOLE.has(node.type) && node.childCount > 0) {
      node.children.forEach(visit);
      return;
    }
    const row = node.startPosition.row - FIRST_ROW;
    if (row < 0 || row >= count) return;
    if (node.type === "}") while (stack.at(-1)?.kind === "case") stack.pop();
    const closes = node.type === "}" || node.type === ")" || node.type === "]";
    const startsLine = previous === undefined || previous.endPosition.row < node.startPosition.row;
    if (startsLine) closedRows = new Set();
    if (closes) {
      const closed = stack.pop();
      if (closed !== undefined && (startsLine || leadingClosers)) closedRows.add(closed.row);
    }
    const isCase = (node.type === "case" || node.type === "default") && CASES.has(node.parent?.type ?? "");
    if (isCase && stack.at(-1)?.kind === "case") stack.pop();
    if (startsLine) {
      // The brace of a switch does not indent its `case` lines, which gofmt keeps level with the switch.
      let depth = open();
      if (node.type === "label_name") depth = Math.max(depth - 1, 0);
      else if (previous !== undefined && previous.type !== "++" && previous.type !== "--" && CONTINUES.test(previous.type)) depth++;
      depths[row] = depth;
      leadingClosers = closes;
    } else if (closes && leadingClosers) depths[row] = open();
    else leadingClosers = false;
    if (node.type === "{") stack.push({ kind: SWITCHES.has(node.parent?.type ?? "") ? "switch" : "{", row });
    else if (node.type === "(" || node.type === "[") stack.push({ kind: node.type, row });
    if (isCase) stack.push({ kind: "case", row });
    previous = node;
  };
  visit(root);
  return depths;
}

/** The statements `source` holds, as one compacted text each, and its lines laid out as gofmt does inside a function body. */
function parseSource(op: string, source: unknown): { statements: string[]; lines: string[] } {
  assertString(op, "source", source);
  const code = source.trim();
  const wrapped = `package p\n\nfunc _() {\n${code}\n}\n`;
  const lines = code.split(/\r?\n/);
  const read = withTree(wrapped, (root) => {
    const children = root.namedChildren.filter((child) => child.type !== "comment");
    // Another function, or a closing brace in the source, would leave more than the one wrapper function.
    if (code === "" || root.hasError || children.length !== 2 || children[1]!.type !== "function_declaration") return undefined;
    const statements = itemsOf(children[1]!.childForFieldName("body")!).filter((item) => item.type !== "comment");
    if (statements.length === 0) return undefined;
    const depths = depthsOf(root, lines.length);
    return {
      statements: statements.map((statement) => compact(statement.text)),
      lines: lines.map((line, index) => (depths[index] === undefined ? (line.trim() === "" ? "" : line) : `${"\t".repeat(depths[index]! + 1)}${line.trim()}`)),
    };
  });
  if (read === undefined || !isValidGo(wrapped)) throw dialectError(`${op} — \`source\` must be one or more Go statements`);
  return read;
}

/** The first of the comment lines that sit directly above `item`, so a comment stays with its statement. */
function leadOf(text: string, items: Node[], index: number): Node {
  let lead = index;
  const ownLine = (node: Node) => node.type === "comment" && text.slice(lineStartOf(text, node.startIndex), node.startIndex).trim() === "";
  while (lead > 0 && ownLine(items[lead - 1]!) && items[lead - 1]!.endPosition.row + 1 === items[lead]!.startPosition.row) lead--;
  return items[lead]!;
}

/** The body rewritten with each statement and comment on its own line. */
function opened(text: string, body: Node, items: Node[]): string {
  const eol = lineEnding(text);
  return splice(text, body.startIndex, body.endIndex, `{${eol}${items.map((item) => `\t${item.text}${eol}`).join("")}}`);
}

interface Placement {
  target: Target;
  label: string;
  position: StatementPosition;
  statements: string[];
  code: string[];
}

function place(text: string, at: Placement, checkSame: boolean): string | undefined {
  return withTree(text, (root) => {
    const found = root.namedChildren.filter(
      (node) =>
        (at.target.type === undefined ? node.type === "function_declaration" : node.type === "method_declaration" && receiverBase(node) === at.target.type) &&
        node.childForFieldName("name")!.text === at.target.name
    );
    const what = at.target.type === undefined ? "function" : "method";
    if (found.length === 0) throw dialectError(`${at.label} — the file does not declare that ${what}`);
    if (found.length > 1) throw dialectError(`${at.label} — the file declares that ${what} more than once, so the name is ambiguous`);
    const body = found[0]!.childForFieldName("body");
    if (body === null) throw dialectError(`${at.label} — that ${what} has no body`);
    const items = itemsOf(body);
    const statements = items.filter((item) => item.type !== "comment");
    if (at.position === "beforeReturn" && statements.at(-1)?.type !== "return_statement") {
      throw dialectError(`${at.label} — the body does not end in a return, so there is no place before it`);
    }
    const count = at.statements.length;
    const from = at.position === "start" ? 0 : at.position === "end" ? statements.length - count : statements.length - 1 - count;
    if (checkSame && from >= 0 && at.statements.every((statement, index) => compact(statements[from + index]?.text ?? "\0") === statement)) return undefined;

    const open = body.children[0]!;
    const close = body.children.at(-1)!;
    const onBraceRow = statements.some((statement) => statement.startPosition.row === open.startPosition.row || statement.endPosition.row === close.startPosition.row);
    if (body.startPosition.row === body.endPosition.row || onBraceRow) return place(opened(text, body, items), at, false);

    const eol = lineEnding(text);
    const lines = at.code.join(eol);
    if (at.position === "beforeReturn") {
      const lead = leadOf(text, items, items.indexOf(statements.at(-1)!));
      const index = lineStartOf(text, lead.startIndex);
      return splice(text, index, index, `${lines}${eol}`);
    }
    const anchor = at.position === "end" && items.length > 0 ? items.at(-1)! : open;
    const index = lineEndOf(text, anchor.endIndex);
    return splice(text, index, index, `${eol}${lines}`);
  });
}

export function addStatement(doc: GoDocument, funcOrMethod: string, source: string, options?: StatementOptions): void {
  const op = "addStatement";
  const target = parseTarget(op, funcOrMethod);
  const position = parsePosition(op, options);
  const { statements, lines } = parseSource(op, source);
  assertNotEmpty(op, doc);
  const edited = place(doc.text, { target, label: `${op}(${JSON.stringify(funcOrMethod)})`, position, statements, code: lines }, true);
  if (edited !== undefined) doc.text = edited;
}
