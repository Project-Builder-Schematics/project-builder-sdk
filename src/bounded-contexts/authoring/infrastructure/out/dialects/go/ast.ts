import { fileURLToPath } from "node:url";
import { Language, Parser, type Node, type Tree } from "web-tree-sitter";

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

/**
 * True when `text` parses as Go with no ERROR or MISSING node and holds a package clause. An
 * empty file is valid: the conformance kit probes every dialect with one, and it has no code to
 * query or edit.
 */
export function isValidGo(text: string): boolean {
  if (text === "") return true;
  return withTree(text, (root) => !root.hasError && root.namedChildren.some((child) => child.type === "package_clause"));
}

/**
 * Wraps `source` in a `GoDocument`, throwing when it is not valid Go syntax or has no package
 * clause. A compile error that is not a syntax error, such as an unknown type, parses.
 */
export function parse(source: string): GoDocument {
  const doc: GoDocument = { text: source.startsWith(BOM) ? source.slice(BOM.length) : source };
  if (!isValidGo(doc.text)) throw new Error("invalid Go");
  if (source.startsWith(BOM)) hadBom.add(doc);
  return doc;
}

export function print(doc: GoDocument): string {
  return hadBom.has(doc) ? BOM + doc.text : doc.text;
}
