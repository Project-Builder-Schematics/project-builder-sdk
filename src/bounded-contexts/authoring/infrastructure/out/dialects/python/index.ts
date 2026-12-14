import { defineDialect, withOps, type GlobOptions, type Handle } from "../../../../domain/services/define-dialect.ts";
import { parse, print, type PythonDocument } from "./ast.ts";
import { pythonOps, type PythonOps } from "./pack.ts";

export * as astLibrary from "web-tree-sitter";
export { isValidPython, language, withTree } from "./ast.ts";
export type { PythonDocument };
export type { BaseClassOptions, ImportOptions, ParameterOptions } from "./ops.ts";
export type {
  AssignmentEntry,
  AssignmentValueKind,
  AttributeEntry,
  CallArgument,
  CallEntry,
  ClassEntry,
  DefinitionEntry,
  DictEntry,
  FunctionEntry,
  ImportBinding,
  ImportEntry,
  MethodEntry,
  DefinitionParameter,
  ParameterKind,
  ReadValue,
} from "./queries.ts";

const pythonDialect = withOps(defineDialect({ extensions: [".py", ".pyi"], ast: { parse, print }, ops: {} }), pythonOps);

/**
 * Opens a `.py` file or a `.pyi` stub file (`.pyw` excluded). A file that is not valid Python 3 syntax is
 * refused with an error the factory can catch; an undefined name or an unresolved import is not
 * checked, since the dialect sees only its file.
 *
 * Five queries read the file and leave it as it is: `calls(callee?)` every call with its
 * arguments as read values with their kinds, its kind, name and receiver, and the qualified name an
 * import gives it, `getAssignments()` every assignment of a variable, an attribute or a string key with the
 * kind of its value, `getDictEntries()` every key and value pair of a dict literal with the read
 * value of each, the kind of the value, the place of the dict and the target that receives it, `getImports()` every import with its module, relative level and bindings, and
 * the absolute module of a relative one, and `getDefinitions()` every top-level function and class
 * with its decorators and parameters, and each class with its bases, attributes, methods and
 * nested definitions.
 *
 * `.modify(fn)` hands `fn` the live `PythonDocument`; query its `text` with `withTree`, or parse
 * it with `astLibrary` (`web-tree-sitter`) and `language`, for anything the queries do not cover.
 *
 * @example
 * import * as python from "@pbuilder/sdk/python";
 *
 * // app.py: import hashlib\ndigest = hashlib.md5(data)\n
 * export const run = async () => {
 *   const weak = await python.find("app.py").calls("hashlib.md5");
 *   // -> [{ callee: "hashlib.md5", line: 2, column: 10, args: [{ text: "data", constant: false }],
 *   //      kind: "method", name: "md5", receiver: "hashlib", qualified: "hashlib.md5" }]
 * };
 */
export function find(path: string): Handle<"found", PythonDocument, PythonOps> {
  return pythonDialect.find(path);
}

/**
 * Opens every file `pattern` matches that this dialect reads, ordered by path; a file of any
 * other extension is left out without an error (A-132). Resolves `[]` when none matches. The
 * pattern syntax and `ignore` are commons `glob`'s, and it sees the run as `find` does.
 *
 * @example
 * import * as python from "@pbuilder/sdk/python";
 *
 * export const run = async () => {
 *   for (const file of await python.glob("src/**\/*.py", { ignore: ["tests/**"] })) await file.getImports();
 * };
 */
export function glob(pattern: string, options?: GlobOptions): Promise<Handle<"found", PythonDocument, PythonOps>[]> {
  return pythonDialect.glob(pattern, options);
}
