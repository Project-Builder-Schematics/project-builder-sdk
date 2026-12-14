import { defineDialect, withOps, type GlobOptions, type Handle } from "../../../../domain/services/define-dialect.ts";
import { parse, print, type PhpDocument } from "./ast.ts";
import type { ConstructorParameterOptions, FromOptions, UseOptions } from "./ops.ts";
import { phpOps, type PhpOps } from "./pack.ts";
import type { PhpAssignedValue, PhpAssignmentEntry } from "./assignments.ts";
import type { PhpResolvedValue } from "./tracing.ts";
import type { PhpCallArgument, PhpCallEntry, PhpMemberEntry, PhpReadValue, PhpTypeEntry, PhpUseEntry } from "./queries.ts";

export * as astLibrary from "web-tree-sitter";
export { isValidPhp, language, withTree } from "./ast.ts";
export type { ConstructorParameterOptions, FromOptions, PhpAssignedValue, PhpAssignmentEntry, PhpCallArgument, PhpCallEntry, PhpMemberEntry, PhpDocument, PhpReadValue, PhpResolvedValue, PhpTypeEntry, PhpUseEntry, UseOptions };

const phpDialect = withOps(defineDialect({ extensions: [".php"], ast: { parse, print }, ops: {} }), phpOps);

/**
 * Opens a `.php` file (`.phtml` excluded). The file is read as PHP runs it: text outside
 * `<?php ... ?>` tags is output, so a file may end with HTML. A file the tree-sitter-php
 * grammar cannot parse fails the factory, and so does one with five compile errors the grammar
 * accepts, such as a class with two parents (A-240). Other compile errors still parse, and the
 * dialect never runs PHP.
 *
 * Every op edits only the bytes it must, and inserted code follows the file's line ending, BOM
 * and member indentation (four spaces when it has none); `.editorconfig` is never read.
 *
 * - `addUse(name, { function?, const?, alias? })` adds a use statement once.
 * - `addBaseType(typeName, base, { from? })` sets the parent of a class, or adds one to an interface.
 * - `addInterface(typeName, interface, { from? })` appends an interface to a class or an enum once.
 * - `addMember(typeName, source)` appends one member; an identical member changes nothing.
 * - `addConstructorParameter(typeName, name, type, { from?, visibility?, readonly? })` appends a
 *   promoted parameter, `private readonly` by default, adding the constructor when there is none.
 *
 * `typeName` names the one class, interface, trait or enum of that name, compared ignoring case.
 * `from` names the namespace that declares the type and adds its `use` unless the file already
 * sees it.
 *
 * Four queries read the file and leave it as it is: `calls(callee?)` every function call, method
 * call, static call and `new`, with its kind, name, receiver, fully qualified name when the file
 * settles it, and arguments as read values; `getUses()` every name the use statements import, with
 * its kind and namespace; `getTypes()` every class, interface, trait and enum at the top level or
 * in a namespace, with its attributes, parents, traits and members; and `getAssignments()` every
 * value the file assigns to a variable, a property, a constant or a key, classified by its syntax.
 *
 * `.modify(fn)` hands `fn` the live `PhpDocument`; query its `text` with `withTree`, or parse it
 * with `astLibrary` (`web-tree-sitter`) and `language`, for anything the ops and queries do not cover.
 *
 * @example
 * import * as php from "@pbuilder/sdk/php";
 *
 * // src/Security.php: <?php\n$hash = md5($password);\n
 * export const run = async () => {
 *   const weak = await php.find("src/Security.php").calls("md5");
 *   // -> [{ callee: "md5", kind: "function", name: "md5", line: 2, column: 9, args: [{ text: "$password", constant: false }] }]
 * };
 *
 * // Orders.php before: <?php\n\nnamespace Shop\Infra;\n\nclass Orders\n{\n}\n
 * export const generate = async () => {
 *   await php
 *     .find("Orders.php")
 *     .addInterface("Orders", "OrderStore", { from: "Shop\Ports" })
 *     .addConstructorParameter("Orders", "db", "PDO");
 * };
 * // -> use Shop\Ports\OrderStore;
 * // ->
 * // -> class Orders implements OrderStore
 * // -> {
 * // ->     public function __construct(private readonly PDO $db)
 * // ->     {
 * // ->     }
 * // -> }
 */
export function find(path: string): Handle<"found", PhpDocument, PhpOps> {
  return phpDialect.find(path);
}

/**
 * Opens every file `pattern` matches that this dialect edits, ordered by path; a file of any
 * other extension is left out without an error (A-132). Resolves `[]` when none matches. The
 * pattern syntax and `ignore` are commons `glob`'s, and it sees the run as `find` does.
 *
 * @example
 * import * as php from "@pbuilder/sdk/php";
 *
 * export const run = async () => {
 *   for (const file of await php.glob("src/**\/*.php", { ignore: ["vendor/**"] })) await file.getTypes();
 * };
 */
export function glob(pattern: string, options?: GlobOptions): Promise<Handle<"found", PhpDocument, PhpOps>[]> {
  return phpDialect.glob(pattern, options);
}
