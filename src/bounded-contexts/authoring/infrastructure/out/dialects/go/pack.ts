import { query, type Query } from "../../../../domain/services/define-dialect.ts";
import type { GoDocument } from "./ast.ts";
import { calls, getDeclarations, getImports } from "./queries.ts";

export type GoOps = {
  calls: Query<GoDocument, [callee?: string], ReturnType<typeof calls>>;
  getImports: Query<GoDocument, [], ReturnType<typeof getImports>>;
  getDeclarations: Query<GoDocument, [], ReturnType<typeof getDeclarations>>;
};

export const goOps: GoOps = {
  calls: query(calls),
  getImports: query(getImports),
  getDeclarations: query(getDeclarations),
};
