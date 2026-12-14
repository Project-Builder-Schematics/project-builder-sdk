import { query, type Query } from "../../../../domain/services/define-dialect.ts";
import type { GoDocument } from "./ast.ts";
import { addFunction, addImport, addMethod, addStructField, addType, type FieldOptions, type ImportOptions } from "./ops.ts";
import { calls, getAssignments, getDeclarations, getImports } from "./queries.ts";

export type GoOps = {
  addImport: (ast: GoDocument, path: string, options?: ImportOptions) => void;
  addStructField: (ast: GoDocument, typeName: string, name: string, type: string, options?: FieldOptions) => void;
  addFunction: (ast: GoDocument, source: string) => void;
  addMethod: (ast: GoDocument, typeName: string, source: string) => void;
  addType: (ast: GoDocument, source: string) => void;
  calls: Query<GoDocument, [callee?: string], ReturnType<typeof calls>>;
  getAssignments: Query<GoDocument, [], ReturnType<typeof getAssignments>>;
  getImports: Query<GoDocument, [], ReturnType<typeof getImports>>;
  getDeclarations: Query<GoDocument, [], ReturnType<typeof getDeclarations>>;
};

export const goOps: GoOps = {
  addImport,
  addStructField,
  addFunction,
  addMethod,
  addType,
  calls: query(calls),
  getAssignments: query(getAssignments),
  getImports: query(getImports),
  getDeclarations: query(getDeclarations),
};
