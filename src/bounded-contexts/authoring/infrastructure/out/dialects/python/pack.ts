import { query, type Query } from "../../../../domain/services/define-dialect.ts";
import type { PythonDocument } from "./ast.ts";
import { addBaseClass, addFunction, addImport, addMember, addParameter, type BaseClassOptions, type ImportOptions, type ParameterOptions } from "./ops.ts";
import { calls, getAssignments, getDefinitions, getDictEntries, getImports } from "./queries.ts";

export type PythonOps = {
  addImport: (ast: PythonDocument, module: string, options?: ImportOptions) => void;
  addBaseClass: (ast: PythonDocument, className: string, base: string, options?: BaseClassOptions) => void;
  addMember: (ast: PythonDocument, className: string, source: string) => void;
  addFunction: (ast: PythonDocument, source: string) => void;
  addParameter: (ast: PythonDocument, target: string, name: string, options?: ParameterOptions) => void;
  calls: Query<PythonDocument, [callee?: string], ReturnType<typeof calls>>;
  getAssignments: Query<PythonDocument, [], ReturnType<typeof getAssignments>>;
  getDictEntries: Query<PythonDocument, [], ReturnType<typeof getDictEntries>>;
  getImports: Query<PythonDocument, [], ReturnType<typeof getImports>>;
  getDefinitions: Query<PythonDocument, [], ReturnType<typeof getDefinitions>>;
};

export const pythonOps: PythonOps = {
  addImport,
  addBaseClass,
  addMember,
  addFunction,
  addParameter,
  calls: query(calls),
  getAssignments: query(getAssignments),
  getDictEntries: query(getDictEntries),
  getImports: query(getImports),
  getDefinitions: query(getDefinitions),
};
