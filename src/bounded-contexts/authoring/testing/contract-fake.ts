// FAKE-01..06 (S-002 full fidelity): seeded flat in-memory tree, single-phase eager apply.
// Tree-first read: staged content takes precedence over the seed.
// served:"tree"|"disk" is fake-internal test state (lastServed), never in the EngineClient.read return.
// Conflict strategy (E-4): create/rename/move/copy/copyIn over a workspace file → the op's `conflict`
// decides (`error` is the default and rejects, `overwrite` replaces, `keep-existing` skips the op);
// over a path the Run created, the last claim wins.
// E-3/X2 (engine#227): An Instruction on a path absent
// from the tree as it is now (never staged, deleted, moved away) → not-found, delete included.

import { posix as path } from "node:path";
import type { EngineClient, InvokeInputs } from "../domain/ports/engine-client.ts";
import type { Batch, ConflictStrategy, Directive } from "../domain/valueobjects/wire.ts";
import { InvokeUnavailableError } from "../domain/valueobjects/invoke-error.ts";
import { exceedsEmitBatchBudget } from "../domain/valueobjects/wire.ts";
import { EMIT_BATCH_BUDGET_BYTES, EMIT_FRAME_ENVELOPE_ALLOWANCE_BYTES, SOURCE_READ_CAP_BYTES } from "../../../shared-kernel/batch-cap.ts";
import { NotUtf8Error } from "../domain/valueobjects/not-utf8-error.ts";
import { ReadTooLargeError } from "../domain/valueobjects/read-error.ts";
import { EmitRejection } from "../domain/ports/emit-rejection.ts";
import { listMatching } from "./glob-pattern.ts";
import { renderPath, renderTemplate, TemplateRenderError } from "./template-render/index.ts";
import { deepEqual } from "../../../platform/deep-equal.ts";
import {
  CONTRACT_FAKE_PREFIX,
  ALREADY_EXISTS,
  DECLARE_CONFLICT_OVERWRITE,
  NOT_FOUND,
  EXCEEDS_SIZE_CAP,
  ROUND_TRIP_FIDELITY_CHECK,
  JSON_SERIALIZATION,
  CLOSES_OVERWRITE_CYCLE,
  MOVE_DESTINATION_SOURCE,
  OPTIONS_NOT_AN_OBJECT,
  RENDER_FAILED,
} from "./rejection-messages.ts";

export type ServedFrom = "tree" | "disk";

// What the fake knows of a path the Run staged: whether its origin is the Run (E-4), and where the
// commit would read its bytes from on the disk: `ref` for a by-reference copy of a workspace file
// (the path itself when a copy back restored it untouched), `movedFrom` for a move of an
// untouched one.
interface PathMeta {
  readonly run: boolean;
  readonly ref?: string;
  readonly movedFrom?: string;
}

export interface ContractFakeOptions {
  seed: Record<string, string>;
  /** Renders the content and the path template of every `create` as the engine does, instead of storing them as written. */
  render?: boolean;
}

// The engine answers -32007 for a file over MaxSourceReadBytes and -32009 for content that is not
// valid UTF-8; the fake rejects both the same way. A seed is a string, so a lone surrogate stands
// for bytes that are not UTF-8.
function readable(filePath: string, content: string): string {
  const size = Buffer.byteLength(content, "utf8");
  if (size > SOURCE_READ_CAP_BYTES) throw new ReadTooLargeError(filePath, size, SOURCE_READ_CAP_BYTES);
  if (!content.isWellFormed()) throw new NotUtf8Error(filePath);
  return content;
}

// The engine renders a wire `create` before it stages anything, so a template that fails rejects the
// whole batch, with the code `unrepresentable`, or `cap` when the rendered path is too long. The
// code is all the wire carries; the rejection also carries the render error as its cause.
function renderCreate(create: Extract<Directive, { op: "create" }>["create"]): { path: string; content: string } {
  const { pathTemplate, template, options } = create;
  if (typeof options !== "object" || options === null || Array.isArray(options)) {
    throw new EmitRejection("unrepresentable", `${CONTRACT_FAKE_PREFIX} create "${pathTemplate}": ${OPTIONS_NOT_AN_OBJECT}`);
  }
  let field: "path" | "content" = "path";
  try {
    const path = renderPath(pathTemplate, options);
    field = "content";
    return { path, content: renderTemplate(template, options) };
  } catch (error) {
    if (!(error instanceof TemplateRenderError)) throw error;
    error.field = field;
    error.path = pathTemplate;
    const code = error.kind === "output-budget" && error.detail.resource === "path" ? "cap" : "unrepresentable";
    throw new EmitRejection(code, `${CONTRACT_FAKE_PREFIX} create "${pathTemplate}": the ${field} ${RENDER_FAILED}: ${error.message}`, undefined, error);
  }
}

export class ContractFake implements EngineClient {
  // Null-prototype + Object.hasOwn everywhere below: a plain-prototype seed object makes
  // "path in seed" / seed[path] leak Object.prototype members ("__proto__", "constructor",
  // "toString", ...) as spuriously present, even when the caller never seeded them.
  readonly #seed: Record<string, string>;
  readonly #tree: Map<string, string> = new Map();
  // ADR-01 two-phase model: #committed is empty until commit() promotes staging into it.
  // read() NEVER consults #committed — read-your-own-writes stays bound to #tree (staging).
  readonly #committed: Map<string, string> = new Map();
  // Tracks paths that have been explicitly deleted (so deleted seed paths stay absent).
  readonly #deleted: Set<string> = new Set();
  // The files on the disk: the seed of a root fake, inherited by its forks.
  #workspace: ReadonlySet<string>;
  // What the fake knows of each path the Run staged (PathMeta); forks start from a copy.
  #meta: Map<string, PathMeta> = new Map();
  readonly #render: boolean;
  lastServed: ServedFrom | null = null;

  constructor({ seed, render = false }: ContractFakeOptions) {
    this.#seed = Object.assign(Object.create(null) as Record<string, string>, seed);
    this.#workspace = new Set(Object.keys(seed));
    this.#render = render;
  }

  async emit(batch: Batch): Promise<void> {
    // boundary REQ-02 (stringify-throw family): BigInt/circular values make
    // JSON.stringify itself throw. Guarded here — once, shared with the cap check below
    // and the round-trip compare — so the throw surfaces as an `emit` rejection instead
    // of an uncaught crash.
    let serialized: string;
    try {
      serialized = JSON.stringify(batch);
    } catch (err) {
      throw new EmitRejection(
        "unrepresentable",
        `${CONTRACT_FAKE_PREFIX} batch failed ${JSON_SERIALIZATION}: "${err instanceof Error ? err.message : String(err)}"`
      );
    }

    // ADR-0019: cap enforced HERE — the fake is the engine stand-in and the sole judge
    // of size (ADR-0018); Session.flush calls emit unconditionally, no SDK-side branch.
    // fit-32 cap-single-source + FEH-01 parity (spec V4 REQ-WPS-04.1): routed through the
    // SAME `exceedsEmitBatchBudget` measurer `StdioEngineClient.emit` uses — the fake and
    // the real transport can never diverge on an accept/reject verdict for the same batch.
    if (exceedsEmitBatchBudget(batch)) {
      const size = Buffer.byteLength(serialized, "utf8");
      throw new EmitRejection(
        "cap",
        `${CONTRACT_FAKE_PREFIX} batch ${EXCEEDS_SIZE_CAP} — ${size} bytes serialized, budget is ${EMIT_BATCH_BUDGET_BYTES} bytes (the frame cap minus the ${EMIT_FRAME_ENVELOPE_ALLOWANCE_BYTES}-byte envelope allowance)`
      );
    }

    // boundary REQ-01/02 (silent-drop family): stringify can SUCCEED while quietly
    // dropping function/undefined/Symbol values — only a structural compare against the
    // original catches that.
    const roundTripped = JSON.parse(serialized) as unknown;
    if (!deepEqual(batch, roundTripped)) {
      throw new EmitRejection(
        "unrepresentable",
        `${CONTRACT_FAKE_PREFIX} batch failed ${ROUND_TRIP_FIDELITY_CHECK}: non-JSON-safe value detected`
      );
    }

    for (const [index, directive] of batch.instructions.entries()) {
      this.#apply(directive, index);
    }
  }

  // ADR-01: promote the staging tree into the committed tree atomically, then clear staging.
  // Staged deletions remove the path from committed. All-or-nothing: a single call promotes
  // the whole staged set.
  async commit(): Promise<void> {
    for (const [p, content] of this.#tree) {
      this.#committed.set(p, content);
    }
    for (const p of this.#deleted) {
      this.#committed.delete(p);
    }
    this.#tree.clear();
    this.#deleted.clear();
    this.#meta.clear();
  }

  // ADR-01: drop the staging tree; the committed tree is untouched.
  async discard(): Promise<void> {
    this.#tree.clear();
    this.#deleted.clear();
    this.#meta.clear();
  }

  // A-9: a fake with no child schematics behaves as an engine that cannot launch one.
  async invoke(_name: string, _inputs?: InvokeInputs): Promise<unknown> {
    throw new InvokeUnavailableError();
  }

  // A-9, for a host of child schematics: a child runs on a fork of what this fake serves now,
  // and a child that succeeds is absorbed, its staged writes and deletions becoming this fake's.
  fork(): ContractFake {
    const view = Object.assign(Object.create(null) as Record<string, string>, this.#seed, Object.fromEntries(this.#tree));
    for (const p of this.#deleted) delete view[p];
    const child = new ContractFake({ seed: view, render: this.#render });
    child.#workspace = this.#workspace;
    child.#meta = new Map(this.#meta);
    return child;
  }

  absorb(child: ContractFake): void {
    for (const [p, content] of child.#tree) {
      this.#tree.set(p, content);
      this.#deleted.delete(p);
      const meta = child.#meta.get(p);
      if (meta === undefined) this.#meta.delete(p);
      else this.#meta.set(p, meta);
    }
    for (const p of child.#deleted) {
      this.#tree.delete(p);
      this.#meta.delete(p);
      this.#deleted.add(p);
    }
  }

  // Test-only assertion accessors (NOT on the EngineClient port).
  committedTree(): ReadonlyMap<string, string> {
    return new Map(this.#committed);
  }

  stagingTree(): ReadonlyMap<string, string> {
    return new Map(this.#tree);
  }

  // ADR-01: not-found returns `undefined` (NOT a throw). Absence is detected by KEY MEMBERSHIP
  // (#deleted.has / !#tree.has / !(in #seed)) — never truthiness — so a seeded "" returns "".
  async read(filePath: string): Promise<string | undefined> {
    if (this.#deleted.has(filePath)) {
      return undefined;
    }
    if (this.#tree.has(filePath)) {
      this.lastServed = "tree";
      return readable(filePath, this.#tree.get(filePath)!);
    }
    if (Object.hasOwn(this.#seed, filePath)) {
      this.lastServed = "disk";
      return readable(filePath, this.#seed[filePath]!);
    }
    return undefined;
  }

  // Sees staging as read() does: staged and seeded paths, minus the deleted ones.
  async list(pattern: string, ignore?: readonly string[]): Promise<readonly string[]> {
    const present = new Set([...Object.keys(this.#seed), ...this.#tree.keys()]);
    for (const p of this.#deleted) present.delete(p);
    return listMatching(present, pattern, ignore);
  }

  #exists(p: string): boolean {
    if (this.#deleted.has(p)) return false;
    return this.#tree.has(p) || Object.hasOwn(this.#seed, p);
  }

  #getContent(p: string): string {
    if (this.#tree.has(p)) return this.#tree.get(p)!;
    return this.#seed[p]!;
  }

  #requireExists(target: string, label: string, pos: { failedIndex: number; appliedCount: number }): void {
    if (!this.#exists(target)) {
      throw new EmitRejection("not-found", `${CONTRACT_FAKE_PREFIX} ${label} ${NOT_FOUND}: "${target}"`, pos);
    }
  }

  // E-4: only a workspace file the Run did not create is in conflict; a path the Run created,
  // copied or moved onto is a free destination, and the last claim wins. In conflict, the
  // Instruction's strategy decides: `overwrite` goes on, `keep-existing` skips the Instruction,
  // and `error` (the default) rejects.
  #proceedPastConflict(
    target: string,
    strategy: ConflictStrategy | undefined,
    label: string,
    pos: { failedIndex: number; appliedCount: number }
  ): boolean {
    if (!this.#workspaceOwned(target) || strategy === "overwrite") return true;
    if (strategy === "keep-existing") return false;
    throw new EmitRejection(
      "collision",
      `${CONTRACT_FAKE_PREFIX} ${label} ${ALREADY_EXISTS} (${DECLARE_CONFLICT_OVERWRITE})`,
      pos
    );
  }

  // E-4: a present path's origin is the Run unless it came from the workspace; a modify or an
  // overwrite keeps it.
  #isRun(p: string): boolean {
    return this.#meta.get(p)?.run ?? !this.#workspace.has(p);
  }

  #workspaceOwned(p: string): boolean {
    return this.#exists(p) && !this.#isRun(p);
  }

  // What lands at `p` is the Run's when nothing was there; over a present path it keeps the
  // path's origin.
  #landsAsRun(p: string): boolean {
    return !this.#exists(p) || this.#isRun(p);
  }

  // The workspace file the commit would read a copy of `p` from: `p` itself while untouched, or
  // the file a by-reference copy at `p` already points at. Staged content has none.
  #referenceOf(p: string): string | undefined {
    const meta = this.#meta.get(p);
    if (meta !== undefined) return meta.ref ?? meta.movedFrom;
    return this.#workspace.has(p) && !this.#tree.has(p) ? p : undefined;
  }

  // Frees `p` for a claim. A move whose source was `p` reads the old bytes before any write,
  // so it turns into a by-reference copy of them.
  #claim(p: string): void {
    if (this.#exists(p)) return;
    for (const [q, meta] of this.#meta) {
      if (meta.movedFrom === p) this.#meta.set(q, { run: meta.run, ref: p });
    }
  }

  #land(p: string, content: string, meta: Omit<PathMeta, "run">): void {
    const run = this.#landsAsRun(p);
    this.#claim(p);
    this.#deleted.delete(p);
    // A copy back onto the file it came from (`ref === p`) restores the untouched file: its
    // original bytes are staged, since a fork's seed may no longer hold them.
    this.#tree.set(p, content);
    this.#meta.set(p, { run, ...meta });
  }

  #release(p: string): void {
    this.#tree.delete(p);
    this.#meta.delete(p);
    this.#deleted.add(p);
  }

  // The commit writes copies one after the other, each reading its source from the disk then.
  // A copy of `ref` landing on the workspace file `p` closes a cycle when `ref` is itself
  // overwritten by a copy that reads, directly or down a chain, the file at `p`: no order of
  // the writes reads every file's original bytes. `vacated` is a move's own source, freed by it.
  #closesCycle(p: string, ref: string, vacated?: string): boolean {
    for (let x = ref, hops = 0; hops <= this.#meta.size; hops++) {
      const meta = this.#meta.get(x);
      if (x === vacated || meta?.ref === undefined || meta.ref === x || !this.#workspace.has(x) || !this.#exists(x)) return false;
      x = meta.ref;
      if (x === p) return true;
    }
    return false;
  }

  #rejectCycle(p: string, ref: string | undefined, label: string, pos: { failedIndex: number; appliedCount: number }, vacated?: string): void {
    if (ref !== undefined && this.#workspace.has(p) && this.#closesCycle(p, ref, vacated)) {
      throw new EmitRejection("collision", `${CONTRACT_FAKE_PREFIX} ${label} ${CLOSES_OVERWRITE_CYCLE}`, pos);
    }
  }

  // move and rename: the source's bytes land at `dst` and `src` is vacated. Onto a path that
  // held a workspace file the commit cannot rename over it, so the move becomes a by-reference
  // copy of the source and the cycle rule applies.
  #move(src: string, dst: string, label: string, pos: { failedIndex: number; appliedCount: number }): void {
    const content = this.#getContent(src);
    const ref = this.#referenceOf(src);
    const meta = this.#meta.get(src);
    if (this.#workspace.has(dst)) {
      this.#rejectCycle(dst, ref, label, pos, src);
      this.#release(src);
      this.#land(dst, content, ref === undefined ? {} : { ref });
      return;
    }
    // An untouched source travels as a move; a by-reference copy keeps its reference.
    const movedFrom = meta === undefined ? ref : meta.movedFrom;
    const carried: Omit<PathMeta, "run"> = movedFrom !== undefined ? { movedFrom } : meta?.ref !== undefined ? { ref: meta.ref } : {};
    this.#release(src);
    this.#land(dst, content, carried);
  }

  // `index` is this directive's position in the batch — every earlier directive already
  // applied (eager array-order apply), so a throw HERE means `appliedCount === index`
  // (emit-rejection-metadata REQ-ERM-01). A rejected directive changes nothing.
  #apply(directive: Directive, index: number): void {
    const pos = { failedIndex: index, appliedCount: index };

    if (directive.op === "create") {
      const { conflict } = directive.create;
      // Without `render` the fake stores the template as content, and its path as the path.
      const { path: target, content } = this.#render ? renderCreate(directive.create) : { path: directive.create.pathTemplate, content: directive.create.template };
      if (!this.#proceedPastConflict(target, conflict, `create collision — "${target}"`, pos)) return;
      this.#land(target, content, {});
      return;
    }

    if (directive.op === "modify") {
      const { path: p, content } = directive.modify;
      // ADR-0017 rule 2: modify never materializes a new file — the target must exist on the
      // tree as it is now (X2).
      this.#requireExists(p, "modify target", pos);
      this.#land(p, content, {});
      return;
    }

    if (directive.op === "delete") {
      const { path: p } = directive.delete;
      // X2: a path never staged, already deleted, or moved away is absent; deleting it is impossible.
      this.#requireExists(p, "delete target", pos);
      this.#release(p);
      return;
    }

    if (directive.op === "rename") {
      const { path: src, newName, conflict } = directive.rename;
      this.#requireExists(src, "rename source", pos);
      const dir = path.dirname(src);
      const dst = dir === "." ? newName : path.join(dir, newName);
      if (!this.#proceedPastConflict(dst, conflict, `rename collision — destination "${dst}"`, pos)) return;
      this.#move(src, dst, `rename collision — destination "${dst}"`, pos);
      return;
    }

    if (directive.op === "copy") {
      const { from, to, conflict } = directive.copy;
      this.#requireExists(from, "copy source", pos);
      // COPY-SRC-MOVE-DST: the commit renames after it copies, so a move destination's bytes
      // are not on the disk when the copy reads them.
      if (this.#meta.get(from)?.movedFrom !== undefined) {
        throw new EmitRejection("collision", `${CONTRACT_FAKE_PREFIX} copy source "${from}" ${MOVE_DESTINATION_SOURCE}`, pos);
      }
      if (!this.#proceedPastConflict(to, conflict, `copy collision — destination "${to}"`, pos)) return;
      const ref = this.#referenceOf(from);
      this.#rejectCycle(to, ref, `copy collision — destination "${to}"`, pos);
      this.#land(to, this.#getContent(from), ref === undefined ? {} : { ref });
      return;
    }

    // ADR-0045 division of labor: the SDK's own pre-emit containment/stat validation is
    // the legitimate origin of a missing-source rejection (REQ-BRC-06) — the fake is NOT
    // required to re-check package disk, so unlike `copy` there is no `#requireExists`
    // call here. Emit-only: a successful copyIn NEVER writes `#tree` (REQ-ATH-15.1, Q21 —
    // no simulation surface ever materializes by-reference bytes) — only the destination
    // collision is checked, mirroring `create`'s own collision semantics (REQ-BRC-05).
    if (directive.op === "copyIn") {
      const { to, conflict } = directive.copyIn;
      this.#proceedPastConflict(to, conflict, `copyIn collision — destination "${to}"`, pos);
      return;
    }

    if (directive.op === "move") {
      const { path: src, toDir, conflict } = directive.move;
      this.#requireExists(src, "move source", pos);
      const base = path.basename(src);
      // Use path.join to normalize trailing-slash toDir (e.g. "lib/" → "lib/foo.ts").
      const dst = path.join(toDir, base);
      // ADR-0017 self-move identity amendment: dst === src is a file-preserving success.
      if (dst === src) return;
      if (!this.#proceedPastConflict(dst, conflict, `move collision — destination "${dst}"`, pos)) return;
      this.#move(src, dst, `move collision — destination "${dst}"`, pos);
      return;
    }

    // Exhaustiveness guard (final-verify remediation): an 8th wire op would otherwise
    // compile through this if-chain and silently no-op — mirrors the `_exhaustive: never`
    // idiom `authoring-error.ts`'s `messageFor`/`originFor` switches already use.
    const _exhaustive: never = directive;
    throw new Error(`unhandled directive op: ${(_exhaustive as Directive).op}`);
  }
}
