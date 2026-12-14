import { query, type Query } from "../../../../domain/services/define-dialect.ts";
import type { PythonDocument } from "./ast.ts";
import { calls, getDefinitions, getImports } from "./queries.ts";

export type PythonOps = {
  calls: Query<PythonDocument, [callee?: string], ReturnType<typeof calls>>;
  getImports: Query<PythonDocument, [], ReturnType<typeof getImports>>;
  getDefinitions: Query<PythonDocument, [], ReturnType<typeof getDefinitions>>;
};

export const pythonOps: PythonOps = {
  calls: query(calls),
  getImports: query(getImports),
  getDefinitions: query(getDefinitions),
};
