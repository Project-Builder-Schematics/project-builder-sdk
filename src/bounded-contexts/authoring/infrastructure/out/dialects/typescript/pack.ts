// The runtime op pack lives apart from index.ts so a dialect that extends TypeScript
// (src/dialects/nestjs) composes the same ops without importing the `find` entry point.
import { query, typeQuery } from "../../../../domain/services/define-dialect.ts";
import {
  addImport,
  addDefaultImport,
  addNamespaceImport,
  addTypeImport,
  addSideEffectImport,
  addReExport,
  addExportAll,
  addFunction,
  addVariable,
  addClass,
  removeImport,
  removeExport,
  removeExportAll,
} from "./ops.ts";
import { addArrayElement } from "./array-element.ts";
import { sortImports } from "./import-order.ts";
import { addClassProperty } from "./class-property.ts";
import { assignments, calls, getImports } from "./queries.ts";
import { typesOf } from "./type-view.ts";

export const typescriptOps = {
  addImport,
  addDefaultImport,
  addNamespaceImport,
  addTypeImport,
  addSideEffectImport,
  addReExport,
  addExportAll,
  addFunction,
  addVariable,
  addClass,
  removeImport,
  removeExport,
  removeExportAll,
  addArrayElement,
  addClassProperty,
  sortImports,
  calls: query(calls),
  assignments: query(assignments),
  getImports: query(getImports),
  types: typeQuery("typescript", "types", typesOf),
};
