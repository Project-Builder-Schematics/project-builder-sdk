import { defineDialect, withOps, type GlobOptions, type Handle } from "../../../../domain/services/define-dialect.ts";
import { parse, print, type GoDocument } from "./ast.ts";
import { goOps, type GoOps } from "./pack.ts";

export * as astLibrary from "web-tree-sitter";
export { isValidGo, language, withTree } from "./ast.ts";
export type { GoDocument };

const goDialect = withOps(defineDialect({ extensions: [".go"], ast: { parse, print }, ops: {} }), goOps);

/**
 * Opens a `.go` file for reading and editing. `go.mod` and `go.sum` are refused. A file that is
 * not valid Go syntax, or has no package clause, fails the factory; a compile error such as an
 * unknown type or an unused import does not, since the dialect has no compiler.
 *
 * Three queries read the file and leave it as it is: `calls(callee?)` every call and every
 * conversion written like one, `getImports()` every import, and `getDeclarations()` every struct,
 * interface, function and method declared at the top level. `.modify(fn)` hands `fn` the live
 * `GoDocument`; query its `text` with `withTree`, or parse it with `astLibrary`
 * (`web-tree-sitter`) and `language`, for anything the queries do not cover.
 *
 * @example
 * import * as go from "@pbuilder/sdk/go";
 *
 * // main.go: package main\n\nimport "crypto/md5"\n\nfunc main() {\n\th := md5.New()\n}\n
 * export const run = async () => {
 *   const found = await go.find("main.go").calls("md5.New");
 * };
 * // -> [{ callee: "md5.New", line: 6, column: 7, args: [] }]
 */
export function find(path: string): Handle<"found", GoDocument, GoOps> {
  return goDialect.find(path);
}

/**
 * Opens every file `pattern` matches that this dialect edits, ordered by path; a file of any
 * other extension is left out without an error (A-132). Resolves `[]` when none matches. The
 * pattern syntax and `ignore` are commons `glob`'s, and it sees the run as `find` does.
 *
 * @example
 * import * as go from "@pbuilder/sdk/go";
 *
 * export const run = async () => {
 *   for (const file of await go.glob("**\/*.go")) await file.getImports();
 * };
 */
export function glob(pattern: string, options?: GlobOptions): Promise<Handle<"found", GoDocument, GoOps>[]> {
  return goDialect.glob(pattern, options);
}
