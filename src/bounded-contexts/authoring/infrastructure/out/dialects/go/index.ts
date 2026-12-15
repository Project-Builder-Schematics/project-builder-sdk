import { defineDialect, withOps, type GlobOptions, type Handle } from "../../../../domain/services/define-dialect.ts";
import { parse, print, type GoDocument } from "./ast.ts";
import { goOps, type GoOps } from "./pack.ts";

export * as astLibrary from "web-tree-sitter";
export { isValidGo, language, withTree } from "./ast.ts";
export type { GoDocument };
export type {
  AssignmentEntry,
  AssignmentValue,
  CallArgument,
  CallEntry,
  CompositeFieldEntry,
  CompositeLiteralEntry,
  DeclarationEntry,
  LocalType,
  ReadValue,
  ResolvedValue,
  SelectorEntry,
  ValueKind,
} from "./queries.ts";
export type { StatementOptions, StatementPosition } from "./ops.ts";

const goDialect = withOps(defineDialect({ extensions: [".go"], ast: { parse, print }, ops: {} }), goOps);

/**
 * Opens a `.go` file for reading and editing. `go.mod` and `go.sum` are refused. A file that is
 * not valid Go syntax, or has no package clause, fails the factory; a compile error such as an
 * unknown type or an unused import does not, since the dialect has no compiler.
 *
 * Six queries read the file and leave it as it is: `calls(callee?)` every call and every
 * conversion written like one, with its `kind`, `name`, `receiver` and, when an import binds it,
 * `qualified` (read `qualified ?? callee` for one name per call); `getAssignments()` every value
 * bound to a name, a field or a key; `getCompositeLiterals()` every composite literal with its type
 * and keyed fields; `getImports()` every import; and `getDeclarations()` every struct, interface,
 * function, method, defined type and alias, and the types declared inside functions; and
 * `getSelectors(selector?)` every selector expression that is not what a call calls, such as
 * `http.DefaultClient`, with `qualified` when an import binds its operand. Each argument of `calls`
 * has a `kind` read from its syntax, and a name argument has `resolved` when its function settles
 * the value it holds, or `reaching`, every value that can reach it, when branches assign it.
 *
 * Six ops edit it, write gofmt's layout, and leave the file as it is when the code is already
 * there: `addImport(path, { name? })` adds an import in its sorted group, `addStructField(typeName,
 * name, type, { tag? })` appends a field and realigns its section, `addFunction(source)` appends a
 * function, `addMethod(typeName, source)` adds a method after the type's other methods, and
 * `addType(source)` appends one type declaration, and `addStatement(funcOrMethod, source, { position? })`
 * writes statements at the start, the end or before the final return of one function or method. An
 * invalid argument, or a function, method or type of the same name with another text, rejects before
 * the file is touched. `.modify(fn)` hands `fn` the live `GoDocument`; query its `text` with
 * `withTree`, or parse it with `astLibrary` (`web-tree-sitter`) and `language`, for anything the
 * ops and queries do not cover.
 *
 * @example
 * import * as go from "@pbuilder/sdk/go";
 *
 * // user.go: package domain\n\ntype User struct {\n\tID int `json:"id"`\n}\n
 * export const run = async () => {
 *   await go.find("user.go")
 *     .addImport("time")
 *     .addStructField("User", "CreatedAt", "time.Time", { tag: 'json:"created_at"' })
 *     .addMethod("User", "func (u User) Key() int { return u.ID }");
 * };
 * // -> package domain\n\nimport "time"\n\ntype User struct {\n\tID        int       `json:"id"`\n\tCreatedAt time.Time `json:"created_at"`\n}\n\nfunc (u User) Key() int { return u.ID }\n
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
