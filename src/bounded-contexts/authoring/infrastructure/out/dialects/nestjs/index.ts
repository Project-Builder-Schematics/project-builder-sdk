import type { SourceFile } from "ts-morph";
import { defineDialect, defineOpPack, query, withOps, type GlobOptions, type Handle, type Query } from "../../../../domain/services/define-dialect.ts";
import { parse, print, retire } from "../typescript/ast.ts";
import { TYPESCRIPT_SETTINGS } from "../typescript/settings.ts";
import { typescriptOps } from "../typescript/pack.ts";
import { addController, addExport, addModuleImport, addProvider } from "./ops.ts";
import { getModules } from "./queries.ts";

export * as astLibrary from "ts-morph";

type ModuleOps = {
  addProvider: (ast: SourceFile, name: string, from: string) => void;
  addController: (ast: SourceFile, name: string, from: string) => void;
  addModuleImport: (ast: SourceFile, name: string, from: string) => void;
  addExport: (ast: SourceFile, name: string, from: string) => void;
  getModules: Query<SourceFile, [], ReturnType<typeof getModules>>;
};

type NestOps = typeof typescriptOps & ModuleOps;

const moduleOps = defineOpPack<SourceFile, ModuleOps>({ addProvider, addController, addModuleImport, addExport, getModules: query(getModules) });

const baseDialect = defineDialect({
  extensions: [".ts"],
  ast: { parse, print, retire },
  ops: {},
  settings: TYPESCRIPT_SETTINGS,
});

const nestjsDialect = withOps(baseDialect, typescriptOps, moduleOps);

/**
 * Opens a `.ts` file of a NestJS project for editing. The handle carries every
 * `@pbuilder/sdk/typescript` op plus the `@Module` ops below, chained on one handle and
 * written once.
 *
 * `addProvider`, `addController`, `addModuleImport` and `addExport` each take
 * `(name, from)`: they add `import { name } from "from"` with the same rules as `addImport`,
 * then append `name` to the `providers`, `controllers`, `imports` or `exports` array of the
 * file's only `@Module` class, creating the metadata object or the array when missing. They
 * reject, leaving the file unchanged, when the file has no `@Module` class or more than one,
 * or when the metadata or the array is not a literal. Use `.modify(fn)` for those files and
 * for entries that are not a plain class name, such as `ConfigModule.forRoot()`.
 *
 * `getModules()` is a query: it resolves to `[{ className, line, column, providers, controllers,
 * imports, exports }]`, one entry for each top-level `@Module` class, and leaves the file as it is.
 * Each list holds the elements of that list as read values with their `line` and `column`.
 *
 * @example
 * import * as nestjs from "@pbuilder/sdk/nestjs";
 *
 * // src/app.module.ts before:
 * // @Module({ providers: [AppService] })
 * // export class AppModule {}
 * export const run = async () => {
 *   await nestjs
 *     .find("src/app.module.ts")
 *     .addModuleImport("UsersModule", "./users/users.module")
 *     .addProvider("UsersService", "./users/users.service");
 * };
 * // -> import { UsersModule } from "./users/users.module";
 * // -> import { UsersService } from "./users/users.service";
 * // ->
 * // -> @Module({ providers: [AppService, UsersService], imports: [UsersModule] })
 * // -> export class AppModule {}
 */
export function find(path: string): Handle<"found", SourceFile, NestOps> {
  return nestjsDialect.find(path);
}

/**
 * Opens every file `pattern` matches that this dialect edits, ordered by path; a file of any
 * other extension is left out without an error (A-132). Resolves `[]` when none matches. The
 * pattern syntax and `ignore` are commons `glob`'s, and it sees the run as `find` does.
 *
 * @example
 * import * as nestjs from "@pbuilder/sdk/nestjs";
 *
 * export const run = async () => {
 *   for (const file of await nestjs.glob("src/**\/*.module.ts")) await file.read();
 * };
 */
export function glob(pattern: string, options?: GlobOptions): Promise<Handle<"found", SourceFile, NestOps>[]> {
  return nestjsDialect.glob(pattern, options);
}
