// Base operation interfaces for all handle types (KIT-04 / ADR-0004 amended by ADR-0010).
// ReadOps: the read path. WriteOps: the write verbs available on all handles.
// Both FoundHandle and WritableHandle compose from these via handle-state.ts.

import type { ConflictStrategy } from "../valueobjects/wire.ts";

export interface ReadOps {
  /**
   * The workspace-relative path this handle addresses: as `find` was given it, as `glob` listed
   * it, or the result path of the write verb that returned the handle.
   */
  readonly path: string;
  read(): Promise<string | undefined>;
}

export interface WriteOps {
  replaceContent(content: string): WritableHandleRef;
  rename(newName: string, opts?: { conflict?: ConflictStrategy }): WritableHandleRef;
  move(toDir: string, opts?: { conflict?: ConflictStrategy }): WritableHandleRef;
  copy(to: string, opts?: { conflict?: ConflictStrategy }): WritableHandleRef;
}

// Forward reference — handle-state.ts provides the concrete type.
// We declare a structural alias here to avoid a circular import.
export interface WritableHandleRef extends ReadOps, WriteOps {}
