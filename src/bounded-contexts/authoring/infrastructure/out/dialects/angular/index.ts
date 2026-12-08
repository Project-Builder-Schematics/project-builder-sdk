import type { SourceFile } from "ts-morph";
import { defineDialect, defineOpPack, query, withOps, type GlobOptions, type Handle, type Query } from "../../../../domain/services/define-dialect.ts";
import { parse, print, retire } from "../typescript/ast.ts";
import { TYPESCRIPT_SETTINGS } from "../typescript/settings.ts";
import { typescriptOps } from "../typescript/pack.ts";
import type { ArrayElement } from "../typescript/array-element.ts";
import {
  addBootstrap,
  addComponentImport,
  addComponentProvider,
  addComputed,
  addDeclaration,
  addInjection,
  addInput,
  addLazyRoute,
  addModel,
  addNgModuleExport,
  addNgModuleImport,
  addNgModuleProvider,
  addOutput,
  addRootProvider,
  addRoute,
  addSignal,
  type InjectionOptions,
  type InputOptions,
  type LazyRouteSpec,
  type NamedImport,
  type OutputOptions,
  type RouteSpec,
  type StateOptions,
} from "./ops.ts";
import { getMembers, getMetadata, getRootProviders, getRoutes } from "./queries.ts";

export * as astLibrary from "ts-morph";
export type { InjectionOptions, InputOptions, LazyRouteSpec, NamedImport, OutputOptions, RouteSpec, StateOptions };

type InsertOp = (ast: SourceFile, element: ArrayElement, imports?: readonly NamedImport[]) => void;

type AngularOps = {
  addComponentImport: InsertOp;
  addComponentProvider: InsertOp;
  addRootProvider: InsertOp;
  addRoute: (ast: SourceFile, route: RouteSpec) => void;
  addLazyRoute: (ast: SourceFile, route: LazyRouteSpec) => void;
  addInjection: (ast: SourceFile, name: string, token: ArrayElement, options?: InjectionOptions) => void;
  addInput: (ast: SourceFile, name: string, options?: InputOptions) => void;
  addModel: (ast: SourceFile, name: string, options?: InputOptions) => void;
  addOutput: (ast: SourceFile, name: string, options?: OutputOptions) => void;
  addSignal: (ast: SourceFile, name: string, initial: string, options?: StateOptions) => void;
  addComputed: (ast: SourceFile, name: string, expression: string, options?: StateOptions) => void;
  addNgModuleImport: InsertOp;
  addDeclaration: InsertOp;
  addNgModuleProvider: InsertOp;
  addNgModuleExport: InsertOp;
  addBootstrap: InsertOp;
  getMetadata: Query<SourceFile, [], ReturnType<typeof getMetadata>>;
  getRootProviders: Query<SourceFile, [], ReturnType<typeof getRootProviders>>;
  getRoutes: Query<SourceFile, [], ReturnType<typeof getRoutes>>;
  getMembers: Query<SourceFile, [], ReturnType<typeof getMembers>>;
};

const angularOps = defineOpPack<SourceFile, AngularOps>({
  addComponentImport,
  addComponentProvider,
  addRootProvider,
  addRoute,
  addLazyRoute,
  addInjection,
  addInput,
  addModel,
  addOutput,
  addSignal,
  addComputed,
  addNgModuleImport,
  addDeclaration,
  addNgModuleProvider,
  addNgModuleExport,
  addBootstrap,
  getMetadata: query(getMetadata),
  getRootProviders: query(getRootProviders),
  getRoutes: query(getRoutes),
  getMembers: query(getMembers),
});

const baseDialect = defineDialect({
  extensions: [".ts"],
  ast: { parse, print, retire },
  ops: {},
  settings: TYPESCRIPT_SETTINGS,
});

const angularDialect = withOps(baseDialect, typescriptOps, angularOps);

/**
 * Opens a `.ts` file of an Angular project for editing. The handle carries every
 * `@pbuilder/sdk/typescript` op plus the Angular ops below, chained on one handle and written
 * once.
 *
 * Each op takes `(element, imports?)`: `element` is an identifier, or `{ expression }` for
 * code such as `provideHttpClient(withFetch())`, and `imports` lists the `{ name, from }`
 * named imports that code needs, each added with `addImport`'s rules. An element already
 * listed is a no-op.
 *
 * - `addComponentImport` / `addComponentProvider` append to `imports` / `providers` of the
 *   file's only `@Component`, creating the metadata object or the array when missing.
 * - `addRootProvider` appends to the root `providers` of the file's only variable typed
 *   `ApplicationConfig`, or of the only `bootstrapApplication(...)` config object.
 * - `addRoute({ path, component, from })` imports `component` and adds an eager route;
 *   `addLazyRoute({ path, loadComponent | loadChildren, export? })` adds a lazy one. Both go
 *   to the file's only variable typed `Routes` or `Route[]`, before a `**` route when there is
 *   one, since the first matching route wins. A different route with the same `path` rejects.
 *
 * They reject, leaving the file unchanged, when the target is missing, ambiguous, or not a
 * literal. Use `.modify(fn)` for those files.
 *
 * Four queries read the file and leave it as it is: `getMetadata()` the lists of every
 * `@Component` and `@NgModule`, `getRootProviders()` the root providers, `getRoutes()` every route
 * with its component or lazy import and its guards, and `getMembers()` the signal-based members and
 * injections of decorated classes. Elements are read values with their `line` and `column`.
 *
 * @example
 * import * as angular from "@pbuilder/sdk/angular";
 *
 * // src/app/app.config.ts before:
 * // export const appConfig: ApplicationConfig = { providers: [provideRouter(routes)] };
 * export const run = async () => {
 *   await angular.find("src/app/app.config.ts").addRootProvider({ expression: "provideHttpClient(withFetch())" }, [
 *     { name: "provideHttpClient", from: "@angular/common/http" },
 *     { name: "withFetch", from: "@angular/common/http" },
 *   ]);
 * };
 * // -> import { provideHttpClient, withFetch } from "@angular/common/http";
 * // -> export const appConfig: ApplicationConfig = { providers: [provideRouter(routes), provideHttpClient(withFetch())] };
 */
export function find(path: string): Handle<"found", SourceFile, AngularOps & typeof typescriptOps> {
  return angularDialect.find(path);
}

/**
 * Opens every file `pattern` matches that this dialect edits, ordered by path; a file of any
 * other extension is left out without an error (A-132). Resolves `[]` when none matches. The
 * pattern syntax and `ignore` are commons `glob`'s, and it sees the run as `find` does.
 *
 * @example
 * import * as angular from "@pbuilder/sdk/angular";
 *
 * export const run = async () => {
 *   for (const file of await angular.glob("src/app/**\/*.ts")) await file.read();
 * };
 */
export function glob(pattern: string, options?: GlobOptions): Promise<Handle<"found", SourceFile, AngularOps & typeof typescriptOps>[]> {
  return angularDialect.glob(pattern, options);
}
