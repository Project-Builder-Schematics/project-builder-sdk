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
    rename(newName: string, opts?: {
        conflict?: ConflictStrategy;
    }): WritableHandleRef;
    move(toDir: string, opts?: {
        conflict?: ConflictStrategy;
    }): WritableHandleRef;
    copy(to: string, opts?: {
        conflict?: ConflictStrategy;
    }): WritableHandleRef;
}
export interface WritableHandleRef extends ReadOps, WriteOps {
}
