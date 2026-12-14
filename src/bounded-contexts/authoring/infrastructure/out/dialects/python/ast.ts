import { fileURLToPath } from "node:url";
import { Language, Parser, type Node, type Tree } from "web-tree-sitter";
import { firstSyntaxError, syntaxError } from "../../../../../../platform/tree-sitter-error.ts";

const BOM = "﻿";

// `ast.parse` is synchronous and loading WASM is not, so the module loads it once at import.
await Parser.init();
/** The tree-sitter Python grammar (tree-sitter-python 0.25.0) the dialect parses with. */
export const language = await Language.load(fileURLToPath(new URL("./tree-sitter-python.wasm", import.meta.url)));
const parser = new Parser();
parser.setLanguage(language);

/**
 * The live document a Python handle edits. `text` is the current source without its UTF-8 BOM
 * (re-added on print). tree-sitter trees are read-only views of a text, so named ops replace
 * `text` with spliced edits; a `.modify(fn)` callback may do the same, parsing `text` with
 * `astLibrary` (`web-tree-sitter`) and `language`.
 *
 * @example
 * import * as python from "@pbuilder/sdk/python";
 *
 * await python.find("app/settings.py").modify((doc) => {
 *   doc.text = doc.text.replace("DEBUG = True", "DEBUG = False");
 * });
 */
export interface PythonDocument {
  text: string;
  /** The workspace path of the file, when it was opened from one; `getImports` resolves relative imports against it. */
  path?: string;
}

const hadBom = new WeakSet<PythonDocument>();

/**
 * Runs `fn` over the root node of a fresh tree of `text` and returns its result. The tree's
 * WebAssembly memory is freed when `fn` returns or throws, so `fn` must return plain data: a
 * node it returns is no longer usable. Throws when tree-sitter returns no tree.
 *
 * @example
 * import * as python from "@pbuilder/sdk/python";
 *
 * export const run = async () => {
 *   const asserts = await python.find("app/auth.py").inspect((doc) =>
 *     python.withTree(doc.text, (root) => root.descendantsOfType("assert_statement").map((node) => node!.startPosition.row + 1))
 *   );
 * };
 */
export function withTree<T>(text: string, fn: (root: Node) => T): T {
  const tree: Tree | null = parser.parse(text);
  if (tree === null) throw new Error("invalid Python");
  try {
    return fn(tree.rootNode);
  } finally {
    tree.delete();
  }
}

const CLAUSES: ReadonlySet<string> = new Set(["elif_clause", "else_clause", "except_clause", "except_group_clause", "finally_clause"]);

/**
 * The indentation before `node` measured with tabs to 8 and to 1 column, as CPython's tokenizer
 * compares it; `undefined` when something other than whitespace precedes it on its line.
 */
function indentOf(text: string, node: Node): [number, number] | undefined {
  const start = text.lastIndexOf("\n", node.startIndex - 1) + 1;
  const indent = text.slice(start, node.startIndex);
  if (!/^[ \t\f]*$/.test(indent)) return undefined;
  let eight = 0;
  for (const char of indent) eight = char === "\t" ? eight + 8 - (eight % 8) : char === "\f" ? 0 : eight + 1;
  return [eight, indent.replaceAll("\f", "").length];
}

const same = (a: [number, number], b: [number, number]): boolean => a[0] === b[0] && a[1] === b[1];
const deeper = (a: [number, number], b: [number, number]): boolean => a[0] > b[0] && a[1] > b[1];

// tree-sitter-python accepts an empty block, an unexpected indent and a dedent to a level no
// enclosing block has, which CPython rejects as IndentationError; this check rejects them too.
function indentationHolds(text: string, root: Node): boolean {
  const statementsOf = (container: Node): Node[] => container.namedChildren.filter((child) => child.type !== "comment");
  for (const statement of statementsOf(root)) {
    const indent = indentOf(text, statement);
    if (indent !== undefined && (indent[0] !== 0 || indent[1] !== 0)) return false;
  }
  for (const block of root.descendantsOfType("block")) {
    const statements = statementsOf(block!);
    if (statements.length === 0) return false;
    const header = indentOf(text, block!.parent!);
    const first = indentOf(text, statements[0]!);
    if (header === undefined || first === undefined) continue;
    if (!deeper(first, header)) return false;
    for (const statement of statements.slice(1)) {
      const indent = indentOf(text, statement);
      if (indent !== undefined && !same(indent, first)) return false;
    }
  }
  for (const clause of root.descendantsOfType([...CLAUSES])) {
    const indent = indentOf(text, clause!);
    const owner = indentOf(text, clause!.parent!);
    if (indent !== undefined && owner !== undefined && !same(indent, owner)) return false;
  }
  return true;
}

/**
 * True when `text` parses as Python 3 with no ERROR or MISSING node and its indentation is one
 * CPython accepts.
 */
export function isValidPython(text: string): boolean {
  return withTree(text, (root) => !root.hasError && indentationHolds(text, root));
}

/**
 * Wraps `source` in a `PythonDocument`, throwing when it is not valid Python 3 syntax. An error
 * that is not a syntax error, such as an undefined name, parses.
 */
export function parse(source: string, options?: { readonly path: string }): PythonDocument {
  const doc: PythonDocument = { text: source.startsWith(BOM) ? source.slice(BOM.length) : source, ...(options !== undefined && { path: options.path }) };
  if (!isValidPython(doc.text)) throw syntaxError("Python", withTree(doc.text, firstSyntaxError));
  if (source.startsWith(BOM)) hadBom.add(doc);
  return doc;
}

export function print(doc: PythonDocument): string {
  return hadBom.has(doc) ? BOM + doc.text : doc.text;
}
