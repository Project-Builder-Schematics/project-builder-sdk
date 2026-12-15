import { query, type Query } from "../../../../domain/services/define-dialect.ts";
import type { GoDocument } from "./ast.ts";
import { addFunction, addImport, addMethod, addStatement, addStructField, addType, type FieldOptions, type ImportOptions, type StatementOptions } from "./ops.ts";
import { calls, getAssignments, getCompositeLiterals, getDeclarations, getImports, getSelectors } from "./queries.ts";

export type GoOps = {
  addImport: (ast: GoDocument, path: string, options?: ImportOptions) => void;
  addStructField: (ast: GoDocument, typeName: string, name: string, type: string, options?: FieldOptions) => void;
  addFunction: (ast: GoDocument, source: string) => void;
  addMethod: (ast: GoDocument, typeName: string, source: string) => void;
  addType: (ast: GoDocument, source: string) => void;
  addStatement: (ast: GoDocument, funcOrMethod: string, source: string, options?: StatementOptions) => void;
  calls: Query<GoDocument, [callee?: string], ReturnType<typeof calls>>;
  getAssignments: Query<GoDocument, [], ReturnType<typeof getAssignments>>;
  getCompositeLiterals: Query<GoDocument, [], ReturnType<typeof getCompositeLiterals>>;
  getImports: Query<GoDocument, [], ReturnType<typeof getImports>>;
  getDeclarations: Query<GoDocument, [], ReturnType<typeof getDeclarations>>;
  getSelectors: Query<GoDocument, [selector?: string], ReturnType<typeof getSelectors>>;
};

export const goOps: GoOps = {
  addImport,
  addStructField,
  addFunction,
  addMethod,
  addType,
  addStatement,
  calls: query(calls),
  getAssignments: query(getAssignments),
  getCompositeLiterals: query(getCompositeLiterals),
  getImports: query(getImports),
  getDeclarations: query(getDeclarations),
  getSelectors: query(getSelectors),
};
