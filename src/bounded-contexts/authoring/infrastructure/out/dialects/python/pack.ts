import { query, type Query } from "../../../../domain/services/define-dialect.ts";
import type { PythonDocument } from "./ast.ts";
import { addBaseClass, addFunction, addImport, addMember, type BaseClassOptions, type ImportOptions } from "./ops.ts";
import { calls, getAssignments, getDefinitions, getImports } from "./queries.ts";

export type PythonOps = {
  addImport: (ast: PythonDocument, module: string, options?: ImportOptions) => void;
  addBaseClass: (ast: PythonDocument, className: string, base: string, options?: BaseClassOptions) => void;
  addMember: (ast: PythonDocument, className: string, source: string) => void;
  addFunction: (ast: PythonDocument, source: string) => void;
  calls: Query<PythonDocument, [callee?: string], ReturnType<typeof calls>>;
  getAssignments: Query<PythonDocument, [], ReturnType<typeof getAssignments>>;
  getImports: Query<PythonDocument, [], ReturnType<typeof getImports>>;
  getDefinitions: Query<PythonDocument, [], ReturnType<typeof getDefinitions>>;
};

export const pythonOps: PythonOps = {
  addImport,
  addBaseClass,
  addMember,
  addFunction,
  calls: query(calls),
  getAssignments: query(getAssignments),
  getImports: query(getImports),
  getDefinitions: query(getDefinitions),
};
