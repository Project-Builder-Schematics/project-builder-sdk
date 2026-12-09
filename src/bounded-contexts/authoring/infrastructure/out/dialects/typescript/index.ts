// S-002: the TypeScript dialect module — `@pbuilder/sdk/typescript` (REQ-TSD-01, frozen
// subpath, ADR-0014 amendment). Composes the sanctioned kit surface ONLY
// (`defineDialect`/`defineOpPack`/`withOps` from `../../core/define-dialect.ts`) — no
// port-internal machinery is imported anywhere in this tree (REQ-DG-04.1, see
// test/fitness/fit-08-no-kit-bleed.test.ts and fit-10-engine-client-port-guard.test.ts).
// Namespace import surface (ADR-0003): `import * as ts from "@pbuilder/sdk/typescript"`,
// then `ts.find(path)`.

import type { SourceFile } from "ts-morph";
import { byExtension, defineDialect, defineOpPack, overrideOps, withOps, withoutOps, type GlobOptions, type Handle, type Query } from "../../../../domain/services/define-dialect.ts";
import { dialectError } from "../../../../domain/valueobjects/dialect-error.ts";
import type { ArrayElement, ArrayLocator } from "./array-element.ts";
import type { ClassPropertyOptions } from "./class-property.ts";
import { addClassProperty } from "./class-property.ts";
import { parse, parseJs, print, retire } from "./ast.ts";
import type { assignments, calls, getImports } from "./queries.ts";
import type { TypeView } from "./type-view.ts";

export type { TypeView };
import { typescriptOps } from "./pack.ts";
import { TYPESCRIPT_SETTINGS } from "./settings.ts";

export * as astLibrary from "ts-morph";

// The shipped op-set; `ops-exact-set.test.ts` pins its exact membership.
type TypeScriptOps = {
  addImport: (ast: SourceFile, name: string, from: string, options?: { position?: "sorted" }) => void;
  addDefaultImport: (ast: SourceFile, name: string, from: string) => void;
  addNamespaceImport: (ast: SourceFile, name: string, from: string) => void;
  addTypeImport: (ast: SourceFile, name: string, from: string) => void;
  addSideEffectImport: (ast: SourceFile, from: string) => void;
  addReExport: (ast: SourceFile, name: string, from: string) => void;
  addExportAll: (ast: SourceFile, from: string, options?: { as?: string }) => void;
  addFunction: (ast: SourceFile, name: string, source: string, options?: { export?: boolean }) => void;
  addVariable: (
    ast: SourceFile,
    name: string,
    initializer: string,
    options?: { export?: boolean; kind?: "const" | "let" | "var" }
  ) => void;
  addClass: (ast: SourceFile, name: string, source: string, options?: { export?: boolean }) => void;
  removeImport: (ast: SourceFile, name: string, from: string) => void;
  removeExport: (ast: SourceFile, name: string, from: string) => void;
  removeExportAll: (ast: SourceFile, from: string, options?: { as?: string }) => void;
  addArrayElement: (ast: SourceFile, locator: ArrayLocator, element: ArrayElement) => void;
  addClassProperty: (ast: SourceFile, className: string, name: string, initializer: string, options?: ClassPropertyOptions) => void;
  sortImports: (ast: SourceFile) => void;
  calls: Query<SourceFile, [callee?: string], ReturnType<typeof calls>>;
  assignments: Query<SourceFile, [property: string], ReturnType<typeof assignments>>;
  getImports: Query<SourceFile, [], ReturnType<typeof getImports>>;
  types: Query<SourceFile, [], TypeView>;
};

const opsPack = defineOpPack<SourceFile, TypeScriptOps>(typescriptOps);

const baseDialect = defineDialect({
  extensions: [".ts", ".mts", ".cts"],
  ast: { parse, print, retire },
  ops: {},
  settings: TYPESCRIPT_SETTINGS,
});

const tsDialect = withOps(baseDialect, opsPack);

// A JavaScript file cannot hold type syntax, so the ops that write it are refused there, as the
// React dialect refuses them on a `.jsx` file.
const jsDialect = overrideOps(
  withoutOps(
    defineDialect({ extensions: [".js", ".mjs", ".cjs"], ast: { parse: parseJs, print, retire }, ops: tsDialect.ops, settings: TYPESCRIPT_SETTINGS }),
    ["addTypeImport"],
    "it writes TypeScript type syntax, which a JavaScript file cannot hold"
  ),
  {
    addClassProperty: (ast, className, name, initializer, options) => {
      if (options?.scope !== undefined || options?.readonly !== undefined) {
        throw dialectError(
          "addClassProperty's `scope` and `readonly` are TypeScript modifiers, which a JavaScript file cannot hold — " +
            "omit them, or use .modify() to make this edit directly."
        );
      }
      addClassProperty(ast, className, name, initializer);
    },
  }
);

const typescriptDialect = byExtension({
  ".ts": tsDialect,
  ".mts": tsDialect,
  ".cts": tsDialect,
  ".js": jsDialect,
  ".mjs": jsDialect,
  ".cjs": jsDialect,
});

/**
 * Opens a TypeScript file for dialect-aware editing — the dialect's entry verb into a Session
 * (REQ-DG-01.2). Returns an awaitable, chainable `Handle` exposing the universal `.modify()`
 * escape hatch plus the dialect's named ops (`addImport`, `addDefaultImport`,
 * `addNamespaceImport`, `addTypeImport`, `addSideEffectImport`, `addReExport`, `addExportAll`,
 * `addFunction`, `addVariable`, `addClass`, `removeImport`, `removeExport`, `removeExportAll`,
 * `addArrayElement`, `addClassProperty`) and the queries `calls`, `assignments` and `getImports`, which
 * resolve to plain data with 1-based `line`/`column`. Reads route through `Session.read` only (REQ-MC-03); edits
 * coalesce into a single `modify` at flush (REQ-MC-01/02).
 *
 * @example
 * import * as ts from "@pbuilder/sdk/typescript";
 *
 * export const run = async () => {
 *   await ts.find("src/index.ts").addImport("readFileSync", "node:fs");
 * };
 */
export function find(path: string): Handle<"found", SourceFile, TypeScriptOps> {
  return typescriptDialect.find(path) as Handle<"found", SourceFile, TypeScriptOps>;
}

/**
 * Opens every file `pattern` matches that this dialect edits, ordered by path; a file of any
 * other extension is left out without an error (A-132). Resolves `[]` when none matches. The
 * pattern syntax and `ignore` are commons `glob`'s, and it sees the run as `find` does.
 *
 * @example
 * import * as ts from "@pbuilder/sdk/typescript";
 *
 * export const run = async () => {
 *   for (const file of await ts.glob("src/**\/*.ts")) await file.read();
 * };
 */
export function glob(pattern: string, options?: GlobOptions): Promise<Handle<"found", SourceFile, TypeScriptOps>[]> {
  return typescriptDialect.glob(pattern, options) as Promise<Handle<"found", SourceFile, TypeScriptOps>[]>;
}
