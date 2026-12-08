// The runtime op pack lives apart from index.ts so a dialect that extends C# (aspnet) composes
// the same ops without importing the `find` entry point.
import { query, type Query } from "../../../../domain/services/define-dialect.ts";
import type { CsharpDocument } from "./ast.ts";
import { addBaseType, addConstructorParameter, addMember, addUsing, type FromOptions, type UsingOptions } from "./ops.ts";
import { calls, getTypes, getUsings } from "./queries.ts";

export type CsharpOps = {
  addUsing: (ast: CsharpDocument, namespace: string, options?: UsingOptions) => void;
  addBaseType: (ast: CsharpDocument, typeName: string, base: string, options?: FromOptions) => void;
  addMember: (ast: CsharpDocument, typeName: string, source: string) => void;
  addConstructorParameter: (ast: CsharpDocument, typeName: string, name: string, type: string, options?: FromOptions) => void;
  calls: Query<CsharpDocument, [callee?: string], ReturnType<typeof calls>>;
  getUsings: Query<CsharpDocument, [], ReturnType<typeof getUsings>>;
  getTypes: Query<CsharpDocument, [], ReturnType<typeof getTypes>>;
};

export const csharpOps: CsharpOps = {
  addUsing,
  addBaseType,
  addMember,
  addConstructorParameter,
  calls: query(calls),
  getUsings: query(getUsings),
  getTypes: query(getTypes),
};
