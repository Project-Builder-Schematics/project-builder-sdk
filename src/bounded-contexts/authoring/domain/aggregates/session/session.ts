// KIT-02 / ADR-0008: holds the pending directive buffer, the EngineClient, and one content
// version per path as typed (A-7). No tree. read() flushes pending BEFORE delegating to the client.
// REQ-KIT-05: flush() is package-internal — called by defineFactory after fn resolves
// so write-only factories (no read call) still emit their batch.

import type { EngineClient, InvokeInputs } from "../../ports/engine-client.ts";
import type { Batch, Directive } from "../../valueobjects/wire.ts";
import { toAuthoringError } from "../../valueobjects/authoring-error.ts";
import { isFileRefusal } from "../../valueobjects/file-refusal.ts";
import { RefusalLedger } from "../../valueobjects/unchecked.ts";

const dirOf = (path: string): string => path.slice(0, path.lastIndexOf("/") + 1);
const baseOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

// A loop, not a /\/+$/ regex: toDir comes from the author, and that regex backtracks polynomially.
function withoutTrailingSlashes(dir: string): string {
  let end = dir.length;
  while (end > 0 && dir[end - 1] === "/") end--;
  return dir.slice(0, end);
}

/** The paths whose content a directive replaces or removes, spelled as the commons verbs spell them; a copy's source is untouched. */
function touchedPaths(directive: Directive): readonly string[] {
  switch (directive.op) {
    case "create":
      return [directive.create.pathTemplate];
    case "modify":
      return [directive.modify.path];
    case "delete":
      return [directive.delete.path];
    case "rename":
      return [directive.rename.path, dirOf(directive.rename.path) + directive.rename.newName];
    case "move":
      return [directive.move.path, `${withoutTrailingSlashes(directive.move.toDir)}/${baseOf(directive.move.path)}`];
    case "copy":
      return [directive.copy.to];
    case "copyIn":
      return [directive.copyIn.to];
  }
}

export class Session {
  /** The files this Session was refused (E-47), whether or not the factory caught the refusal. */
  readonly refusals = new RefusalLedger();
  readonly #client: EngineClient;
  readonly #pending: Directive[] = [];
  readonly #versions = new Map<string, number>();
  // The batches being emitted, so a read or a later flush never overtakes them.
  #emitting: Promise<void> = Promise.resolve();
  #inFlight = 0;
  // A-9: advances when an invoke returns; a handle parsed in an older epoch checks its file again.
  #epoch = 0;
  readonly #inScope: ((path: string) => boolean) | undefined;
  readonly #onTouch: ((path: string, read: (path: string) => Promise<string | undefined>) => void) | undefined;

  /**
   * `inScope`, when given, narrows every listing to the paths it keeps (A-123). `onTouch` hears of
   * each path a directive is buffered for, with a read that sees the engine as it is then.
   */
  constructor(
    client: EngineClient,
    inScope?: (path: string) => boolean,
    onTouch?: (path: string, read: (path: string) => Promise<string | undefined>) => void
  ) {
    this.#client = client;
    this.#inScope = inScope;
    this.#onTouch = onTouch;
  }

  buffer(directive: Directive): void {
    this.#pending.push(directive);
    for (const path of touchedPaths(directive)) {
      this.#onTouch?.(path, (target) => this.#client.read(target));
      this.#versions.set(path, this.versionOf(path) + 1);
    }
  }

  // A-7: how many buffered directives have changed this path's content, keyed by the path as typed.
  versionOf(path: string): number {
    return this.#versions.get(path) ?? 0;
  }

  // SEAM-02 (REQ-03): a defensive copy of the pending buffer for the pending Directives renderer.
  // Later mutations to #pending must NOT affect a snapshot taken earlier.
  pendingDirectives(): readonly Directive[] {
    return this.#pending.slice();
  }

  // Row-141 kept-half: an identity membership check against the LIVE buffer (no defensive
  // copy) for call sites that only need a yes/no answer per directive, e.g. the dialect
  // handle's orphan-guard (#ensureOpen) and row-136's modify-reject predicate.
  isPending(directive: Directive): boolean {
    return this.#pending.includes(directive);
  }

  async read(path: string): Promise<string | undefined> {
    await this.flush();
    return this.#readRecorded(path);
  }

  // A-170: reads the engine as it is, with no flush, so pending edits stay pending.
  peek(path: string): Promise<string | undefined> {
    return this.#readRecorded(path);
  }

  async #readRecorded(path: string): Promise<string | undefined> {
    try {
      return await this.#client.read(path);
    } catch (error) {
      if (isFileRefusal(error)) this.refusals.record(error);
      throw error;
    }
  }

  peekList(pattern: string, ignore?: readonly string[]): Promise<readonly string[]> {
    return this.#client.list(pattern, ignore);
  }

  // A-131: like read(), a listing flushes first, so it sees every write buffered before it.
  async list(pattern: string, ignore?: readonly string[]): Promise<readonly string[]> {
    await this.flush();
    const paths = await this.#client.list(pattern, ignore);
    return this.#inScope === undefined ? paths : paths.filter(this.#inScope);
  }

  // SEAM-03 (ADR-01): thin wrappers delegating to #client. Session owns #client, so the
  // commit boundary stays inside Session — defineFactory never names #client directly.
  async commit(result?: unknown, modulesWithoutTypes?: readonly string[]): Promise<void> {
    await this.#client.commit(result, modulesWithoutTypes);
  }

  async discard(): Promise<void> {
    await this.#client.discard();
  }

  get epoch(): number {
    return this.#epoch;
  }

  // A-9: quiescent before the child starts, so the child sees every edit buffered before it.
  // The epoch advances whether the child succeeded or failed.
  async invoke(name: string, inputs?: InvokeInputs): Promise<unknown> {
    await this.flush();
    try {
      return await this.#client.invoke(name, inputs);
    } finally {
      this.#epoch++;
    }
  }

  // Called by defineFactory after fn resolves (REQ-KIT-05). Also called by read() before
  // delegating to the client (REQ-KIT-02). SEAM-04 (ADR-02): the #client.emit call site is
  // wrapped so a raw engine rejection surfaces as an AuthoringError in author vocabulary,
  // attributed to the ACTUAL offending directive via the rejection's structured metadata
  // (emit-rejection-metadata REQ-ERM-01) — not instructions[0].
  //
  // stdio-engine-client REQ-SEC-08.3/REQ-EXC-01: a TRANSPORT-class fault from the client is
  // NOT an engine rejection — it must reach the runner's classifier as-is (exit 3), never
  // degraded to AuthoringError{unknown} (exit 2). Detected by the error's stable `name`
  // identity, not `instanceof`: importing the TransportFault class here would pull the whole
  // transport client into core's (and the ./commons bundle's) module graph, inverting the
  // port direction. ERM-03's degrade still applies to everything else non-EmitRejection.
  // The batch is taken synchronously, so a read started right after this call already waits for
  // it. With no batch in flight the client's emit starts synchronously, as callers that fire a
  // flush without awaiting it (scaffold's batch cap) rely on; otherwise it waits its turn.
  flush(): Promise<void> {
    if (this.#pending.length === 0) return this.#emitting;
    const batch: Batch = {
      protocolVersion: 1,
      instructions: this.#pending.splice(0),
    };
    const emit = this.#inFlight === 0 ? this.#emit(batch) : this.#emitting.then(() => this.#emit(batch));
    this.#inFlight++;
    const done = (): void => {
      this.#inFlight--;
    };
    this.#emitting = emit.then(done, done);
    return emit;
  }

  async #emit(batch: Batch): Promise<void> {
    try {
      await this.#client.emit(batch);
    } catch (raw) {
      if (raw instanceof Error && raw.name === "TransportFault") throw raw;
      throw toAuthoringError(raw, batch);
    }
  }
}
