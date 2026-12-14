import { fileURLToPath } from "node:url";
import { Language, Parser, type Node, type Tree } from "web-tree-sitter";
import { firstSyntaxError, syntaxError } from "../../../../../../platform/tree-sitter-error.ts";
import { compileChecksHold } from "./checks.ts";

const BOM = "﻿";

// `ast.parse` is synchronous and loading WASM is not, so the module loads it once at import.
await Parser.init();
/**
 * The tree-sitter PHP grammar (the `php` grammar of tree-sitter-php 0.24.2) the dialect parses
 * with. It reads text outside `<?php ... ?>` tags as output, as PHP does, so a file may end with
 * HTML; the `php_only` grammar rejects that.
 */
export const language = await Language.load(fileURLToPath(new URL("./tree-sitter-php.wasm", import.meta.url)));
const parser = new Parser();
parser.setLanguage(language);

/**
 * The live document a PHP handle edits. `text` is the current source without its UTF-8 BOM
 * (re-added on print). tree-sitter trees are read-only views of a text, so named ops replace
 * `text` with spliced edits; a `.modify(fn)` callback may do the same, parsing `text` with
 * `astLibrary` (`web-tree-sitter`) and `language`.
 *
 * @example
 * import * as php from "@pbuilder/sdk/php";
 *
 * await php.find("src/Orders.php").modify((doc) => {
 *   doc.text = doc.text.replace("class Orders", "final class Orders");
 * });
 */
export interface PhpDocument {
  text: string;
}

const hadBom = new WeakSet<PhpDocument>();

/**
 * Runs `fn` over the root node of a fresh tree of `text` and returns its result. The tree's
 * WebAssembly memory is freed when `fn` returns or throws, so `fn` must return plain data: a
 * node it returns is no longer usable. Throws when tree-sitter returns no tree.
 *
 * @example
 * import * as php from "@pbuilder/sdk/php";
 *
 * export const run = async () => {
 *   const echoes = await php.find("index.php").inspect((doc) =>
 *     php.withTree(doc.text, (root) => root.descendantsOfType("echo_statement").map((node) => node!.text))
 *   );
 * };
 */
export function withTree<T>(text: string, fn: (root: Node) => T): T {
  const tree: Tree | null = parser.parse(text);
  if (tree === null) throw new Error("invalid PHP");
  try {
    return fn(tree.rootNode);
  } finally {
    tree.delete();
  }
}

/**
 * True when `text` parses as PHP with no ERROR or MISSING node and has none of the compile errors
 * the grammar skips: a class with two parents, a repeated modifier, `abstract final`, a promoted
 * parameter outside a constructor and a parameter after a variadic one.
 */
export function isValidPhp(text: string): boolean {
  return withTree(text, (root) => !root.hasError && compileChecksHold(root));
}

/**
 * Wraps `source` in a `PhpDocument`, throwing when the grammar reports an error or the source has
 * one of the compile errors `isValidPhp` names. Only those five are checked, so other code PHP
 * refuses still parses. A refusal for a compile error has no position, as the tree holds no error node.
 */
export function parse(source: string): PhpDocument {
  const doc: PhpDocument = { text: source.startsWith(BOM) ? source.slice(BOM.length) : source };
  if (!isValidPhp(doc.text)) throw syntaxError("PHP", withTree(doc.text, firstSyntaxError));
  if (source.startsWith(BOM)) hadBom.add(doc);
  return doc;
}

export function print(doc: PhpDocument): string {
  return hadBom.has(doc) ? BOM + doc.text : doc.text;
}
