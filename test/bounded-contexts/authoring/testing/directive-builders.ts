// Shared Batch/Directive literal builders for ContractFake fidelity suites.
// Kept out of test/support/ (that's runtime-facing) since these build wire literals
// directly, bypassing commons/context — the fidelity suites construct ContractFake
// inputs by hand on purpose (see fidelity.test.ts header).
import type { Batch, ConflictStrategy, Directive, JsonValue } from "../../../../src/bounded-contexts/authoring/domain/valueobjects/wire.ts";

export function batchOf(...instructions: Directive[]): Batch {
  return { protocolVersion: 1, instructions };
}

// Third arg disambiguates by type: a string is the create's conflict strategy (options stays
// `{}`); a JsonValue object is used as create.options (no conflict key) — covers both call
// shapes in use across the fidelity suites without changing any call site.
export function createOp(pathTemplate: string, template: string, conflictOrOptions?: ConflictStrategy | JsonValue): Directive {
  const options: JsonValue = typeof conflictOrOptions === "string" ? {} : (conflictOrOptions ?? {});
  const create: { pathTemplate: string; template: string; options: JsonValue; conflict?: ConflictStrategy } = {
    pathTemplate,
    template,
    options,
  };
  if (typeof conflictOrOptions === "string") create.conflict = conflictOrOptions as ConflictStrategy;
  return { op: "create", create };
}

export function modifyOp(path: string, content: string): Directive {
  return { op: "modify", modify: { path, content } };
}

export function deleteOp(path: string): Directive {
  return { op: "delete", delete: { path } };
}

export function renameOp(path: string, newName: string, conflict?: ConflictStrategy): Directive {
  const op: { path: string; newName: string; conflict?: ConflictStrategy } = { path, newName };
  if (conflict !== undefined) op.conflict = conflict;
  return { op: "rename", rename: op };
}

export function copyOp(from: string, to: string, conflict?: ConflictStrategy): Directive {
  const op: { from: string; to: string; conflict?: ConflictStrategy } = { from, to };
  if (conflict !== undefined) op.conflict = conflict;
  return { op: "copy", copy: op };
}

export function copyInOp(from: string, to: string, conflict?: ConflictStrategy): Directive {
  const op: { from: string; to: string; conflict?: ConflictStrategy } = { from, to };
  if (conflict !== undefined) op.conflict = conflict;
  return { op: "copyIn", copyIn: op };
}

export function moveOp(path: string, toDir: string, conflict?: ConflictStrategy): Directive {
  const move: { path: string; toDir: string; conflict?: ConflictStrategy } = { path, toDir };
  if (conflict !== undefined) move.conflict = conflict;
  return { op: "move", move };
}
