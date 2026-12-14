import { query, type Query } from "../../../../domain/services/define-dialect.ts";
import type { PhpDocument } from "./ast.ts";
import { addBaseType, addConstructorParameter, addInterface, addMember, addUse, type ConstructorParameterOptions, type FromOptions, type UseOptions } from "./ops.ts";
import { getAssignments } from "./assignments.ts";
import { calls, getTypes, getUses } from "./queries.ts";

export type PhpOps = {
  addUse: (ast: PhpDocument, name: string, options?: UseOptions) => void;
  addBaseType: (ast: PhpDocument, typeName: string, base: string, options?: FromOptions) => void;
  addInterface: (ast: PhpDocument, typeName: string, iface: string, options?: FromOptions) => void;
  addMember: (ast: PhpDocument, typeName: string, source: string) => void;
  addConstructorParameter: (ast: PhpDocument, typeName: string, name: string, type: string, options?: ConstructorParameterOptions) => void;
  calls: Query<PhpDocument, [callee?: string], ReturnType<typeof calls>>;
  getUses: Query<PhpDocument, [], ReturnType<typeof getUses>>;
  getTypes: Query<PhpDocument, [], ReturnType<typeof getTypes>>;
  getAssignments: Query<PhpDocument, [], ReturnType<typeof getAssignments>>;
};

export const phpOps: PhpOps = {
  addUse,
  addBaseType,
  addInterface,
  addMember,
  addConstructorParameter,
  calls: query(calls),
  getUses: query(getUses),
  getTypes: query(getTypes),
  getAssignments: query(getAssignments),
};
