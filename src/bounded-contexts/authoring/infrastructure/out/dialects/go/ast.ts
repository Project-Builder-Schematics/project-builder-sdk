import { fileURLToPath } from "node:url";
import { Language, Parser, type Node, type Tree } from "web-tree-sitter";
import { firstSyntaxError, syntaxError } from "../../../../../../platform/tree-sitter-error.ts";

const BOM = "﻿";

// `ast.parse` is synchronous and loading WASM is not, so the module loads it once at import.
await Parser.init();
/** The tree-sitter Go grammar (tree-sitter-go 0.25.0) the dialect parses with. */
export const language = await Language.load(fileURLToPath(new URL("./tree-sitter-go.wasm", import.meta.url)));
const parser = new Parser();
parser.setLanguage(language);

/**
 * The live document a Go handle edits. `text` is the current source without its UTF-8 BOM
 * (re-added on print). tree-sitter trees are read-only views of a text, so a `.modify(fn)`
 * callback replaces `text` and may parse it with `astLibrary` (`web-tree-sitter`) and `language`.
 *
 * @example
 * import * as go from "@pbuilder/sdk/go";
 *
 * await go.find("main.go").modify((doc) => {
 *   doc.text = doc.text.replace("func old()", "func renamed()");
 * });
 */
export interface GoDocument {
  text: string;
}

const hadBom = new WeakSet<GoDocument>();

/**
 * Runs `fn` over the root node of a fresh tree of `text` and returns its result. The tree's
 * WebAssembly memory is freed when `fn` returns or throws, so `fn` must return plain data: a
 * node it returns is no longer usable. Throws when tree-sitter returns no tree.
 *
 * @example
 * import * as go from "@pbuilder/sdk/go";
 *
 * export const run = async () => {
 *   const specs = await go.find("main.go").inspect((doc) =>
 *     go.withTree(doc.text, (root) => root.descendantsOfType("import_spec").map((node) => node!.text))
 *   );
 * };
 */
export function withTree<T>(text: string, fn: (root: Node) => T): T {
  const tree: Tree | null = parser.parse(text);
  if (tree === null) throw new Error("invalid Go");
  try {
    return fn(tree.rootNode);
  } finally {
    tree.delete();
  }
}

const LITERALS: ReadonlySet<string> = new Set([
  "interpreted_string_literal",
  "raw_string_literal",
  "rune_literal",
  "int_literal",
  "float_literal",
  "imaginary_literal",
]);
const ENDS_STATEMENT: ReadonlySet<string> = new Set(["true", "false", "nil", "iota", "break", "continue", "fallthrough", "return", "++", "--", ")", "]", "}"]);

/**
 * Where Go's lexer inserts a semicolon: after a token that can end a statement when a line break
 * follows it, even one inside a comment. tree-sitter-go ignores the rule, so the text is checked
 * again with those semicolons written out.
 */
function semicolonSites(text: string, root: Node): number[] {
  const sites: number[] = [];
  const cursor = root.walk();
  let last: Node | undefined;
  const settle = (next: Node) => {
    if (last !== undefined && text.slice(last.endIndex, next.startIndex).includes("\n")) sites.push(last.endIndex);
    last = undefined;
  };
  for (let done = false; !done; ) {
    const node = cursor.currentNode;
    const token = LITERALS.has(node.type) || node.childCount === 0;
    if (token && node.type !== "comment") {
      settle(node);
      if (/identifier$|^label_name$/.test(node.type) || LITERALS.has(node.type) || ENDS_STATEMENT.has(node.type)) last = node;
    }
    if (!token && cursor.gotoFirstChild()) continue;
    while (!cursor.gotoNextSibling()) {
      if (!cursor.gotoParent()) {
        done = true;
        break;
      }
    }
  }
  return sites;
}

// The grammar parses statements at the top level of a file; Go does not.
const TOP_LEVEL: ReadonlySet<string> = new Set([
  "import_declaration",
  "function_declaration",
  "method_declaration",
  "type_declaration",
  "const_declaration",
  "var_declaration",
]);

function hasStructureError(root: Node): boolean {
  const children = root.namedChildren.filter((child) => child.type !== "comment");
  if (children[0]?.type !== "package_clause") return true;
  let past = false;
  for (const child of children.slice(1)) {
    if (!TOP_LEVEL.has(child.type)) return true;
    if (child.type === "import_declaration") {
      if (past) return true;
    } else past = true;
  }
  return [...root.descendantsOfType("go_statement"), ...root.descendantsOfType("defer_statement")].some(
    (statement) => statement!.namedChildren.find((child) => child.type !== "comment")?.type !== "call_expression"
  );
}

/**
 * True when `text` parses as Go with no ERROR or MISSING node and holds a package clause. An
 * empty file is valid: the conformance kit probes every dialect with one, and it has no code to
 * query or edit. The check also applies what the grammar leaves out: Go's automatic semicolons,
 * one leading package clause with the imports before every other declaration, and a call after
 * `go` and `defer`.
 */
export function isValidGo(text: string): boolean {
  if (text === "") return true;
  // Go's lexer also ends the last line with a semicolon, which the grammar asks for with a line break.
  if (!text.endsWith("\n")) return isValidGo(`${text}\n`);
  const sites = withTree(text, (root) => (root.hasError || hasStructureError(root) ? undefined : semicolonSites(text, root)));
  if (sites === undefined) return false;
  if (sites.length === 0) return true;
  let written = "";
  let from = 0;
  for (const site of sites) {
    written += `${text.slice(from, site)};`;
    from = site;
  }
  return withTree(written + text.slice(from), (root) => !root.hasError && !hasStructureError(root));
}

/**
 * Wraps `source` in a `GoDocument`, throwing when it is not valid Go syntax or has no package
 * clause. A compile error that is not a syntax error, such as an unknown type, parses.
 */
export function parse(source: string): GoDocument {
  const doc: GoDocument = { text: source.startsWith(BOM) ? source.slice(BOM.length) : source };
  if (!isValidGo(doc.text)) throw syntaxError("Go", withTree(doc.text.endsWith("\n") ? doc.text : `${doc.text}\n`, firstSyntaxError));
  if (source.startsWith(BOM)) hadBom.add(doc);
  return doc;
}

export function print(doc: GoDocument): string {
  return hadBom.has(doc) ? BOM + doc.text : doc.text;
}
